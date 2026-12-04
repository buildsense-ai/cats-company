"""Lease-fenced worker for the CTYun managed Slurm CPU pilot."""

import argparse
import json
import logging
import os
import re
import sys
import time
import uuid
from datetime import datetime, timezone

from cloud import Busy, Cloud, MutationLockTimeout, Rejected, WorkerError, http_request, https_base, identifier
from slurm import ImageUnavailable, Slurm, timestamp


TOKEN = re.compile(r"hpc_([0-9a-f]{32})")
FAILED_CLOUD = {"failed", "cancel", "console_failed"}
POLL_SECONDS = 4
CLAIM_SLICE_SECONDS = 30
RECOVERY_GRACE_SECONDS = 10 * 60
NOT_SUBMITTED = "NOT_SUBMITTED"
# A provider expand job can stay pending while the nodes it created are already registered.
# After this grace period the worker adopts the observed nodes instead of waiting forever.
EXPAND_ADOPT_SECONDS = 3 * 60
# The create-queue job is reported long after the queue is usable; after this
# grace the worker adopts the visible queue instead of waiting for the receipt.
QUEUE_ADOPT_SECONDS = 8
MAX_SLURM_WALL_SECONDS = (1 << 31) - 1 - 120
# Per-task node ceiling when the worker config does not say otherwise. The API
# quotes at most 8 nodes, so the worker accepts the same number instead of the
# pilot's literal 2; operators can lower it with `max_nodes` in the config.
DEFAULT_MAX_NODES = 8
# A platform deploy restarts the API for a minute or two; the worker's writes are
# idempotent, so it waits the window out instead of losing the operation receipt.
CATS_RETRY_DELAYS = (1, 2, 4, 8, 15, 30, 30, 30, 30, 30)
CATS_RETRY_STATUSES = (400, 408, 429)
# A 400 that carries the platform's own error code may still be a truncated
# request from a container swap; two quick retries tell them apart.
CATS_REFUSAL_RETRIES = 2
def platform_error(body):
    """True when the response is the platform's own refusal, not a proxy error.

    A deploy answers 400 with an empty or HTML body; the compute endpoint answers
    with {"error": "invalid_compute_worker_request"}. Only the latter means the
    request was understood and refused.
    """
    try:
        payload = json.loads(body or "")
    except (TypeError, ValueError):
        return False
    return isinstance(payload, dict) and isinstance(payload.get("error"), str) and bool(payload["error"])


SLEEP = time.sleep
LOG = logging.getLogger("hpc-task-worker")


class LeaseError(Exception):
    pass


class FinishRejected(WorkerError):
    pass


class UpdateRejected(WorkerError):
    """The platform refused a progress write for a reason retrying cannot fix."""


class LeaseLost(LeaseError):
    """Our lease no longer owns the task; re-read it instead of guessing."""


class Cats:
    def __init__(self, base, token, transport=http_request):
        self.url = https_base(base) + "/api/compute/worker"
        self.headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        self.transport = transport

    def post(self, action, **payload):
        return self.transport("POST", self.url, self.headers, json.dumps(dict(action=action, **payload)))

    def claim(self):
        status, body = self.post("claim")
        if status == 204:
            return None
        if status != 200:
            raise WorkerError(f"Cats claim returned HTTP {status}")
        try:
            return json.loads(body)
        except ValueError:
            raise WorkerError("Cats claim returned invalid JSON") from None

    def update(self, action, run, progress):
        status, body, failure = None, "", None
        refusals = 0
        for delay in (0,) + CATS_RETRY_DELAYS:
            if delay:
                LOG.info("%s waits %ss before retrying %s", run["quote_id"], delay, action)
                SLEEP(delay)
            try:
                status, body = self.post(action, quote_id=run["quote_id"], lease=run["lease"], progress=progress)
            except WorkerError as exc:
                # Connection refused or reset: the platform is restarting.
                status, failure = None, exc
                continue
            if status == 400 and platform_error(body):
                # A container swap can cut the request body in half, and a
                # truncated body reaches the handler as an invalid request. That
                # is indistinguishable from a real refusal by status alone, so
                # give it two quick retries before believing it — and keep the
                # body, because that is the only thing that tells them apart.
                refusals += 1
                LOG.warning("%s %s answered HTTP 400: %s", run["quote_id"], action, body[:160])
                if refusals > CATS_REFUSAL_RETRIES:
                    break
                failure, status = f"HTTP 400 {body[:80]}", status
                SLEEP(refusals)
                continue
            if status >= 500 or (status in CATS_RETRY_STATUSES and not platform_error(body)):
                # A deploy restarts the server and its ingress answers 400/502/503
                # for a few seconds. Every write here is idempotent (same progress
                # snapshot, first settle wins), so ride the window out instead of
                # turning it into a reconcile that loses the operation receipt. A
                # 400 that carries the platform's own error code falls through to
                # the short retry above instead.
                failure, status = f"HTTP {status}", status
                continue
            break
        if status is None or status >= 500 or (status in CATS_RETRY_STATUSES and not platform_error(body)):
            raise LeaseError(f"Cats {action} never reached the platform ({failure or status})")
        if action in ("finish", "settle") and status == 422:
            raise FinishRejected(f"Cats {action} rejected the job evidence (HTTP 422)")
        if status in (404, 409, 410):
            # The lease moved or the task is gone: stop and let the next claim
            # read the platform's truth instead of replaying a stale snapshot.
            raise LeaseLost(f"Cats {action} no longer owns the task (HTTP {status})")
        if 400 <= status < 500:
            # 4xx means the platform understood us and said no: retrying the same
            # request forever is what turned one bad payload into a sixteen-hour
            # stall. Escalate instead — but carry the code so a person can act.
            raise UpdateRejected(f"Cats {action} returned HTTP {status}: {body[:200]}")


def now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")

CLUSTER_MUTATION_PHASES = frozenset({
    "prepare", "create_intent", "queue_created", "expand_intent", "discover_disks",
    "slurm_done", "shrink_intent", "nodes_released", "delete_intent",
})


class ProvisionLease:
    """One task at a time may create a queue and expand it.

    E-HPC serializes queue and node mutations per cluster: a second concurrent
    expand is rejected without a job receipt. The lease is a small file beside
    the mutation lock, so both worker processes on the manager agree on who owns
    the cluster. A lease left behind by a dead worker expires after ttl seconds.
    """

    def __init__(self, path, owner, ttl_seconds):
        self.path = path or ""
        self.owner = owner
        self.ttl = max(60, int(ttl_seconds or 900))

    def _owner(self):
        try:
            with open(self.path, encoding="utf-8") as source:
                return source.read().strip().split("\n", 1)[0]
        except FileNotFoundError:
            return None

    def acquire(self):
        if not self.path:
            return True
        for _ in range(2):
            try:
                handle = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            except FileExistsError:
                if self._owner() == self.owner:
                    self.renew()
                    return True
                try:
                    age = time.time() - os.stat(self.path).st_mtime
                except FileNotFoundError:
                    continue
                if age <= self.ttl:
                    return False
                try:
                    os.unlink(self.path)
                except FileNotFoundError:
                    pass
                continue
            with os.fdopen(handle, "w", encoding="utf-8") as lease:
                lease.write(self.owner + "\n" + now())
            return True
        return False

    def renew(self):
        if not self.path:
            return
        try:
            os.utime(self.path, None)
        except FileNotFoundError:
            pass

    def release(self):
        if self.path and self._owner() == self.owner:
            try:
                os.unlink(self.path)
            except FileNotFoundError:
                pass


def direct(func, *args):
    return func(*args)


def same_enum(left, right):
    return type(left) is type(right) and left == right

def resource_budget_seconds(run):
    if not isinstance(run, dict) or not isinstance(run.get("task"), dict):
        return 0
    spec = run["task"]
    explicit = spec.get("max_resource_seconds_per_node")
    if type(explicit) is int and explicit > 0:
        return explicit
    nodes = spec.get("nodes")
    max_node_seconds = run.get("max_node_seconds")
    if type(nodes) is not int or nodes < 1 or type(max_node_seconds) is not int or max_node_seconds < 1:
        return 0
    if max_node_seconds % nodes:
        return 0
    return max_node_seconds // nodes


class Task:
    def __init__(self, cats, cloud, slurm, run, max_nodes=DEFAULT_MAX_NODES):
        if not isinstance(run, dict) or not all(
            isinstance(run.get(key), str) and TOKEN.fullmatch(run[key]) for key in ("quote_id", "lease")
        ):
            raise WorkerError("invalid Cats claim identity")
        if run.get("state") != "active" or not isinstance(run.get("progress"), dict):
            raise WorkerError("invalid Cats claim state or progress")
        self.cats, self.cloud, self.slurm, self.run = cats, cloud, slurm, run
        # Node ceiling per task. It used to be the literal 2 of the pilot; the
        # provider expands every node of a task in one order, so the only real
        # limits are the cluster's capacity and this guard. Operators raise it in
        # the worker config (`max_nodes`), never per task.
        self.max_nodes = max(1, int(max_nodes))
        self.progress = dict(run["progress"])
        # The reason a task is about to be rejected. delete_empty() captures it
        # before the delete-queue request overwrites progress.problem with its
        # EOP trace, so the caller reads why capacity never arrived instead of a
        # generic "provider rejected" that may not even be true.
        self.release_problem = ""
        hex_id = TOKEN.fullmatch(run["quote_id"])[1]
        self.queue = "ct" + hex_id[:13]
        self.job = "cats-hpc-" + hex_id
        self.spec = run.get("task")
        self.confirmed = run.get("confirmed_at")
        self.lease = ProvisionLease(
            getattr(cloud, "provision_lease_file", ""), run["quote_id"],
            getattr(cloud, "provision_lease_ttl", 900),
        )
        self.steps = {
            "prepare": self.prepare, "create_intent": self.created, "create_rejected": self.create_rejected,
            "queue_created": self.expand, "expand_intent": self.expanded, "expand_rejected": self.delete_empty,
            "discover_disks": self.discover_disks, "nodes_ready": self.submit, "submit_intent": self.recover_submit,
            "slurm_running": self.slurm_terminal, "slurm_done": self.settle_then_shrink, "shrink_intent": self.shrunk,
            "shrink_sent": self.shrink_settled,
            "nodes_released": self.delete_empty, "delete_intent": self.deleted,
            "released": self.finish, "rejected": self.finish,
        }

    def save(self):
        self.cats.update("save", self.run, self.progress)

    def move(self, phase, **fields):
        if self.progress.get("phase") != phase and fields.get("phase_since") is None:
            fields["phase_since"] = now()
        if phase != "reconcile":
            # Retry bookkeeping belongs to reconcile only; a stale value would
            # send a later reconcile back to a phase this task has left behind.
            fields.setdefault("retry_phase", "")
        # One line per transition: the phases that cost the caller wall time are
        # queue creation, expansion and Slurm hand-off, and this is where the
        # numbers come from when someone asks why a run took ten minutes.
        if self.progress.get("phase") != phase:
            LOG.info("%s %s -> %s after %ds", self.run["quote_id"], self.progress.get("phase") or "start",
                     phase, self.phase_stalled_for())
        self.progress.update(dict(fields, phase=phase, problem=fields.get("problem", "")))
        self.save()
        return "next"

    def check(self, func, *args):
        self.save()
        return func(*args)
    def escalate(self, problem, phase=None):
        # A reconcile write can itself be rejected — that is how one bad payload
        # turns into a silent loop. Log first, then try to record it. The phase to
        # retry is recorded explicitly: it cannot be recovered from the note.
        LOG.error("%s %s", self.run["quote_id"], problem)
        try:
            self.move("reconcile", problem=problem, retry_phase=phase or self.progress.get("phase", ""))
        except WorkerError as exc:
            LOG.error("%s cannot record reconcile: %s", self.run["quote_id"], exc)

    def phase_budget(self, phase):
        # Every phase must finish inside its budget: a silent stall is what let one
        # task sit in slurm_done for sixteen hours without anyone noticing.
        if phase == "slurm_running":
            return int(self.spec.get("wall_seconds", 0)) + 900
        if phase in ("slurm_done", "shrink_intent", "shrink_sent", "nodes_released", "delete_intent"):
            return 1200
        return 900

    def phase_stalled_for(self):
        since = self.progress.get("phase_since")
        if not since:
            return 0
        try:
            elapsed = (datetime.now(timezone.utc) - timestamp(since)).total_seconds()
        except (WorkerError, TypeError, ValueError):
            return 0
        return int(elapsed) if elapsed > 0 else 0

    def retry_phase(self):
        # The phase to retry is remembered explicitly. It used to be recovered by
        # splitting the problem note on ":", which only works for the
        # "{phase}: {error}" shape; "manual_finish: …" or "stalled in …" parsed
        # into a label no step answers to, and the task could never leave
        # reconcile (nor release its nodes) again.
        for candidate in (self.progress.get("retry_phase"),
                          (self.progress.get("problem") or "").split(":", 1)[0]):
            if candidate in self.steps:
                return candidate
        return ""

    def salvage_phase(self):
        # Last resort: nothing recoverable is recorded, so drive the task through
        # a teardown path that always converges instead of looping on an
        # unrecognized label while the nodes keep billing.
        if self.progress.get("slurm_done_at"):
            return "slurm_done"
        if self.progress.get("queue_id") or self.progress.get("node_ids"):
            return "nodes_released"
        return "released"

    def advance(self):
        phase = self.progress.get("phase") or "prepare"
        if phase == "reconcile":
            phase = self.retry_phase()
            if not phase:
                phase = self.salvage_phase()
                LOG.error("%s has no retry phase (%s); salvaging through %s", self.run["quote_id"],
                          (self.progress.get("problem") or "")[:120], phase)
            # Restore the phase before running it: the server validates the phase
            # it is asked to settle (and compares the whole progress payload), so
            # a settle sent from the reconcile label is rejected as unverified.
            self.progress["phase"] = phase
            self.progress["phase_since"] = now()
            try:
                self.save()
            except WorkerError as exc:
                self.escalate(f"{phase}: cannot persist the retry: {exc}", phase=phase)
                return "reconcile"
        if phase not in self.steps:
            self.move("reconcile", problem=f"unknown_phase: {phase}")
            return "reconcile"
        try:
            if self.progress.get("queue_name", self.queue) != self.queue:
                raise WorkerError("persisted queue name does not match the task")
            self.validate_spec()
            stalled = self.phase_stalled_for()
            if stalled > self.phase_budget(phase):
                problem = f"stalled in {phase} for {stalled}s (budget {self.phase_budget(phase)}s)"
                self.escalate(problem, phase=phase)
                return "reconcile"
            if phase in CLUSTER_MUTATION_PHASES and not self.lease.acquire():
                LOG.info("%s waits for the cluster mutation lease", self.run["quote_id"])
                return "wait"
            if phase in CLUSTER_MUTATION_PHASES and not self.progress.get("lease_acquired_at"):
                self.progress["lease_acquired_at"] = now()
                self.save()
            if phase == "create_intent" and not self.progress.get("queue_create_operation"):
                outcome = self.recover_create_intent()
            elif phase == "expand_intent" and not self.progress.get("expand_operation"):
                outcome = self.recover_expand_intent()
            elif phase == "shrink_intent" and not self.progress.get("shrink_operation"):
                outcome = self.recover_shrink_intent()
            elif phase == "delete_intent" and not self.progress.get("queue_delete_operation"):
                outcome = self.recover_delete_intent()
            else:
                outcome = self.steps[phase]()
        except FinishRejected as exc:
            problem = f"manual_finish: {phase}: {exc}"
            self.move("reconcile", problem=problem, retry_phase=phase)
            LOG.error("%s %s", self.run["quote_id"], problem)
            return "reconcile"
        except UpdateRejected as exc:
            self.escalate(f"{phase}: {exc}", phase=phase)
            return "reconcile"
        except WorkerError as exc:
            problem = f"{phase}: {exc}"
            if self.progress.get("problem") != problem:
                self.move("reconcile", problem=problem, retry_phase=phase)
            LOG.warning("%s %s", self.run["quote_id"], problem)
            return "reconcile"
        if self.progress.get("phase") not in CLUSTER_MUTATION_PHASES:
            self.lease.release()
        return outcome

    def validate_spec(self):
        spec = self.spec
        if not isinstance(spec, dict) or any(type(spec.get(key)) is not int or spec[key] < 1 for key in (
            "nodes", "logical_cpus", "memory_mib", "wall_seconds",
        )):
            raise WorkerError("invalid pilot allocation")
        if spec["nodes"] > self.max_nodes or spec["wall_seconds"] > MAX_SLURM_WALL_SECONDS or spec["wall_seconds"] % 60:
            raise WorkerError("allocation is outside the supported node count or Slurm time range")
        workload = spec.get("workload")
        if workload is not None:
            if not isinstance(workload, dict):
                raise WorkerError("invalid workload")
            command = workload.get("command")
            if not isinstance(command, str) or not command.strip() or len(command) > 8192:
                raise WorkerError("invalid workload command")
            image = workload.get("image", "")
            if image and not isinstance(image, str):
                raise WorkerError("invalid workload image")
            if image and not re.fullmatch(r"docker://[A-Za-z0-9][A-Za-z0-9._/:@+-]{2,255}|/[A-Za-z0-9._/-]{2,255}\.sif", image):
                raise WorkerError("invalid workload image")
            workdir = workload.get("workdir", "")
            if workdir and (not isinstance(workdir, str) or not re.fullmatch(r"/[A-Za-z0-9._/-]{1,255}", workdir)):
                raise WorkerError("invalid workload directory")
        if "max_resource_seconds_per_node" in spec:
            cap = spec["max_resource_seconds_per_node"]
            if type(cap) is not int or cap < spec["wall_seconds"] or cap % 60:
                raise WorkerError("invalid resource budget")
        if resource_budget_seconds(self.run) < spec["wall_seconds"]:
            raise WorkerError("invalid resource budget")
        for key, capacity in (("logical_cpus", "sku_logical_cpus"), ("memory_mib", "sku_memory_mib")):
            if type(self.run.get(capacity)) is not int or spec[key] > self.run[capacity]:
                raise WorkerError("allocation exceeds the quoted SKU capacity")
        timestamp(self.confirmed)

    def recovery_mature(self):
        # The grace covers a stalled provider call, not time spent queueing for
        # the cluster lease, so the clock starts when this task first held it.
        value = (self.progress.get("lease_acquired_at") or self.progress.get("provision_started_at")
                 or self.confirmed)
        try:
            return (datetime.now(timezone.utc) - timestamp(value)).total_seconds() >= RECOVERY_GRACE_SECONDS
        except WorkerError:
            return False

    def recovered_operation(self, kind):
        return f"recovered-{kind}-{self.run['quote_id'][4:]}"

    def clear_capacity_progress(self, keep_queue=False):
        clear = {
            "queue_id", "queue_create_operation", "queue_delete_operation", "expand_operation", "shrink_operation",
            "master_order_id", "provision_started_at", "node_ids", "node_names", "instance_ids", "volume_ids",
            "slurm_job_id", "slurm_state", "slurm_exit_code", "slurm_elapsed_seconds", "slurm_allocated_cpus",
            "slurm_requested_memory", "slurm_node_list",
        }
        if keep_queue:
            clear.discard("queue_id")
        self.progress = {key: value for key, value in self.progress.items() if key not in clear}


    def reject_without_capacity(self, problem):
        self.clear_capacity_progress()
        self.progress.update(phase="rejected", problem=problem, released_at=now())
        self.save()
        return "next"

    def recover_create_intent(self):
        queue = self.queue_record()
        if queue is not None:
            self.queue_record(bound=True)
            if self.own_queue_nodes():
                raise WorkerError("queue appeared with nodes while queue creation was unconfirmed")
            return self.move("queue_created", queue_id=queue["queueUUID"])
        if self.own_queue_nodes():
            raise WorkerError("queue creation was unconfirmed but task nodes remain")
        if not self.recovery_mature():
            return "wait"
        return self.reject_without_capacity("queue creation was unconfirmed and no task queue or nodes remain")

    def recover_expand_intent(self):
        queue = self.queue_record()
        if queue is None:
            if self.own_queue_nodes():
                raise WorkerError("expansion was unconfirmed but task nodes remain without a queue")
            if not self.recovery_mature():
                return "wait"
            if any(self.progress.get(key) for key in ("node_ids", "instance_ids", "volume_ids")):
                raise WorkerError("expanded resources are unconfirmed and persisted ownership is incomplete")
            return self.reject_without_capacity("expansion was unconfirmed and no task queue or nodes remain")
        actual = self.own_queue_nodes()
        if not actual:
            if not self.recovery_mature():
                return "wait"
            if any(self.progress.get(key) for key in ("node_ids", "instance_ids", "volume_ids")):
                raise WorkerError("expanded resources are unconfirmed and persisted ownership is incomplete")
            # The queue is ours but no node ever appeared: the expansion never
            # landed. Raising here only bounced the task between reconcile and
            # expand_intent forever (two workers take turns every lease), so tear
            # the empty queue down through the normal path and settle at zero.
            # The provisioning trace must go with it: the zero-usage teardown
            # refuses to run while it still looks like capacity was requested.
            for key in ("expand_operation", "expand_sent_at", "provision_started_at"):
                self.progress.pop(key, None)
            return self.move("nodes_released",
                             problem="expansion was unconfirmed and the task queue stayed empty")
        ownership = self.ownership()
        if not self.progress.get("provision_started_at"):
            ownership["provision_started_at"] = now()
        return self.move("discover_disks", expand_operation=self.recovered_operation("expand"), **ownership)

    def recover_shrink_intent(self):
        if not self.recovery_mature():
            return "wait"
        if self.absence(with_resources=True):
            return self.move("nodes_released", shrink_operation=self.recovered_operation("shrink"))
        # The shrink request never produced a receipt but the nodes are still ours: send it
        # again instead of waiting forever for an absence that will not happen by itself.
        return self.retry_shrink()

    def recover_delete_intent(self):
        if self.queue_record() is None:
            if not self.absence(with_resources=bool(self.progress.get("shrink_operation"))):
                self.lease.release()
                return "wait"
            return self.move("delete_intent", queue_delete_operation=self.recovered_operation("delete-queue"))
        sent_at = self.progress.get("queue_delete_sent_at")
        if not sent_at:
            self.progress["queue_delete_sent_at"] = now()
            self.save()
            self.lease.release()
            return "wait"
        if (datetime.now(timezone.utc) - timestamp(sent_at)).total_seconds() < RECOVERY_GRACE_SECONDS:
            self.lease.release()
            return "wait"
        # An exact, empty task queue can be deleted again after an unconfirmed request.
        outcome = self.delete_empty()
        if outcome == "wait" and self.progress.get("phase") == "delete_intent":
            self.lease.release()
        return outcome

    def queue_record(self, bound=False):
        queues = self.cloud.pages("list_queues", {}, self.check)
        ids = [identifier(row["queueUUID"]) for row in queues]
        names = [identifier(row["queueName"]) for row in queues]
        if len(set(ids)) != len(ids) or len(set(names)) != len(names):
            raise WorkerError("queue list has repeated names or UUIDs")
        queue = next((row for row in queues if row["queueName"] == self.queue), None)
        expected = self.progress.get("queue_id")
        if expected and ((queue is None and expected in ids) or (queue is not None and queue["queueUUID"] != expected)):
            raise WorkerError("persisted queue UUID and name no longer agree")
        if bound:
            if queue is None:
                raise WorkerError("task queue is not visible")
            if not same_enum(queue["default"], self.cloud.nondefault_value):
                raise WorkerError("task queue is not confirmed non-default")
        return queue

    def nodes(self):
        records = self.cloud.pages("list_nodes", {}, self.check)
        ids = [identifier(row["nodeUUID"]) for row in records]
        if len(set(ids)) != len(ids):
            raise WorkerError("cluster node list has repeated UUIDs")
        return records

    def own_queue_nodes(self):
        return [row for row in self.nodes() if row["queueName"] == self.queue]

    def request(self, phase, action, receipt, context, intent=None, rejected=None, resend=None):
        request_id = str(uuid.uuid4())
        trace = f"EOP request ID {request_id}"

        def save_intent():
            # Refresh the lease after acquiring the cloud lock and before sending the mutation.
            fields = dict(intent or {})
            if action == "delete_queue":
                fields["queue_delete_sent_at"] = now()
            self.move(phase, problem=trace, **fields)

        try:
            result = self.cloud.outcome(action, direct, request_id, before_send=save_intent, **context)
        except MutationLockTimeout:
            return "wait"
        except Busy as exc:
            # The cluster still runs another task's expand or shrink. Holding the
            # lease while waiting keeps every mutation serialized, so the retry
            # lands as soon as that job is finished instead of parking the task
            # in reconcile and needing an operator.
            started = self.progress.get("cluster_busy_since") or now()
            waited = (datetime.now(timezone.utc) - timestamp(started)).total_seconds()
            if waited >= self.cloud.cluster_busy_wait_seconds:
                self.move("reconcile", retry_phase=phase,
                          problem=f"{phase}: {exc}; {trace}; cluster stayed busy for {int(waited)}s")
                return "reconcile"
            self.move(resend or phase, problem=f"waiting for the cluster to finish another job: {exc}",
                      cluster_busy_since=started)
            LOG.info("%s waits for the cluster to finish another job (%ds)", self.run["quote_id"], int(waited))
            return "wait"
        except WorkerError as exc:
            if isinstance(exc, Rejected) and rejected is not None:
                if action == "expand":
                    return self.move(rejected, provision_started_at=None, problem=str(exc))
                return self.move(rejected, problem=str(exc))
            self.move("reconcile", retry_phase=phase, problem=f"{phase}: {exc}; {trace}; jobUUID unconfirmed")
            return "reconcile"
        self.progress.pop("cluster_busy_since", None)
        evidence = {receipt: result["jobUUID"]}
        if action == "expand" and result.get("masterOrderID"):
            evidence["master_order_id"] = result["masterOrderID"]
        return self.move(phase, **evidence)

    def operation_status(self, receipt):
        job_uuid = self.progress.get(receipt)
        if not job_uuid:
            trace = re.search(r"EOP request ID [0-9a-f-]{36}", self.progress.get("problem", ""))
            suffix = f"; {trace[0]}" if trace else ""
            raise WorkerError(f"jobUUID unconfirmed for {receipt}; provider operation ID required{suffix}")
        status = self.cloud.status(job_uuid, self.check)
        if status == "success" or status in FAILED_CLOUD or status == "force_completed" or status in self.cloud.pending:
            return status
        raise WorkerError(f"provider returned an unrecognized job result: {status}")

    def confirmed_job(self, receipt):
        status = self.operation_status(receipt)
        if status == "success":
            return True
        if status in FAILED_CLOUD or status == "force_completed":
            raise WorkerError(f"provider operation result is {status}")
        return False

    def prepare(self):
        self.sku()
        try:
            self.staged_image()
        except ImageUnavailable as exc:
            # Nothing has been provisioned yet, so this costs the caller nothing.
            LOG.error("%s %s", self.run["quote_id"], exc)
            return self.reject_without_capacity(str(exc))
        if self.queue_record() is not None:
            raise WorkerError("queue name existed before create")
        return self.request("create_intent", "create_queue", "queue_create_operation", {"queueName": self.queue},
                            intent={"queue_name": self.queue}, rejected="create_rejected", resend="prepare")

    def staged_image(self):
        # The compute nodes have no internet: resolve the quoted image to the copy
        # an operator already converted onto the shared disk, before any capacity
        # exists. An image that is not staged is refused here instead of after two
        # nodes have been provisioned for a pull that cannot succeed.
        workload = self.spec.get("workload") or {}
        image = workload.get("image") or ""
        if not image:
            return
        resolved = self.slurm.staged_image(image)
        if resolved != image:
            workload["image"] = resolved
            LOG.info("%s runs %s from the staged copy", self.run["quote_id"], resolved)

    def created(self):
        # The provider reports the create-queue job well after the queue is usable;
        # waiting for that receipt held every run for a minute before the VM request
        # was even sent. Adopt the queue once it has been visible past a short grace,
        # and keep the receipt as the fallback when the queue has not appeared yet.
        if self.phase_stalled_for() >= QUEUE_ADOPT_SECONDS:
            try:
                queue = self.queue_record()
            except WorkerError as exc:
                # A queue that is still being created can show up in the list with
                # an identifier that does not parse yet. That is not a task failure,
                # just not-yet: keep waiting instead of escalating to reconcile.
                LOG.info("%s waits for the queue record: %s", self.run["quote_id"], exc)
                queue = None
            if queue is not None and same_enum(queue["default"], self.cloud.nondefault_value):
                LOG.info("%s adopts queue %s before the provider reports it", self.run["quote_id"], self.queue)
                return self.move("queue_created", queue_id=queue["queueUUID"])
        if not self.confirmed_job("queue_create_operation"):
            return "wait"
        queue = self.queue_record(bound=True)
        return self.move("queue_created", queue_id=queue["queueUUID"])

    def create_rejected(self):
        if self.queue_record() is not None:
            raise WorkerError("queue appeared after the explicit create rejection")
        return self.move("rejected", released_at=now(), problem="provider explicitly rejected queue creation")

    def sku(self):
        sku = self.run.get("sku")
        if not isinstance(sku, str) or sku not in self.cloud.skus:
            raise WorkerError("quoted SKU has no operator mapping")
        return self.cloud.skus[sku]

    def expand(self):
        self.queue_record(bound=True)
        if self.own_queue_nodes():
            raise WorkerError("owned queue was not empty before expand")
        sku = self.sku()
        context = dict(queueUUID=self.progress["queue_id"], count=self.spec["nodes"],
                       imageUUID=sku["imageUUID"], specificationUUID=sku["specificationUUID"])
        return self.request("expand_intent", "expand", "expand_operation", context,
                            intent={"expand_sent_at": now()}, rejected="expand_rejected", resend="queue_created")

    def ownership(self):
        actual = self.own_queue_nodes()
        if len(actual) != self.spec["nodes"]:
            raise WorkerError("task queue does not contain the exact quoted node count")
        identifiers = {"node_ids": "nodeUUID", "node_names": "nodeName", "instance_ids": "instanceID"}
        fields = {key: [identifier(row[field]) for row in actual] for key, field in identifiers.items()}
        if any(len(set(values)) != len(values) for values in fields.values()):
            raise WorkerError("task queue does not uniquely identify nodes and instances")
        sku = self.sku()
        if any(row["specificationName"] != sku["specificationName"] or any(
            not same_enum(row[key], value) for key, value in self.cloud.node_values.items()
        ) for row in actual):
            raise WorkerError("queue nodes do not match the quoted VM on-demand manual compute SKU")
        # Three arrays describe the same ordered set of nodes.
        order = sorted(range(len(actual)), key=fields["node_ids"].__getitem__)
        return {key: [values[index] for index in order] for key, values in fields.items()}

    def verify_ownership(self):
        self.queue_record(bound=True)
        if any(self.progress.get(key) != value for key, value in self.ownership().items()):
            raise WorkerError("queue nodes no longer match persisted ownership")

    def expanded(self):
        status = self.operation_status("expand_operation")
        if status != "success":
            if status in FAILED_CLOUD or status == "force_completed":
                raise WorkerError(f"provider operation result is {status}")
            if not self.adoptable_expand():
                return "wait"
            LOG.warning("%s adopted nodes while the provider expand job is still %s", self.run["quote_id"], status)
        self.queue_record(bound=True)
        ownership = self.ownership()
        if not self.progress.get("provision_started_at"):
            ownership["provision_started_at"] = now()
        return self.move("discover_disks", **ownership)

    def adoptable_expand(self):
        # The provider expand job only reports success when the whole order is
        # finished, which took about seven minutes in production while the nodes
        # joined Slurm after two. Adopt as soon as the quoted nodes are visible;
        # the disk and Slurm checks that follow still gate the actual run.
        sent = self.progress.get("expand_sent_at")
        if not sent:
            return False
        try:
            if (datetime.now(timezone.utc) - timestamp(sent)).total_seconds() < self.cloud.expand_adopt_seconds:
                return False
            return len(self.own_queue_nodes()) == self.spec["nodes"]
        except WorkerError:
            return False

    def disks(self):
        volumes = []
        for instance in self.progress["instance_ids"]:
            record = self.cloud.by_id("ecs", instance, self.check)
            if record is None:
                raise WorkerError("owned instance is not yet visible in ECS")
            volume = identifier(record["volumeID"])
            disk = self.cloud.by_id("evs", volume, self.check)
            if disk is None or disk["instanceID"] != instance or disk["system"] is not True:
                raise WorkerError("EVS did not verify the instance system disk")
            volumes.append(volume)
        if len(set(volumes)) != len(volumes):
            raise WorkerError("ECS did not identify distinct system disks")
        return volumes

    def discover_disks(self):
        self.verify_ownership()
        return self.move("nodes_ready", volume_ids=self.disks())

    def submit(self):
        self.verify_ownership()
        names = self.progress["node_names"]
        readiness = self.slurm.readiness(self.queue, names, self.check)
        if readiness != "ready":
            # "missing": the provider has not registered the nodes with Slurm yet.
            # "blocked": they are registered in a state no job can ever start on.
            # Anything else (configuring, powering up, mixed) queues the job now.
            if readiness == "blocked":
                LOG.warning("%s waits for Slurm to unblock %s", self.run["quote_id"], names)
            return "wait"
        if self.slurm.recover(self.queue, self.job, self.confirmed, self.check):
            raise WorkerError("Slurm job name existed before submission intent")
        self.move("submit_intent", submit_intent_at=now())
        try:
            job_id = self.slurm.submit(self.queue, names, self.job, self.spec, self.check)
        except WorkerError as exc:
            self.move("reconcile", retry_phase="submit_intent", problem=f"submit_intent: {exc}; Slurm submission unconfirmed")
            return "reconcile"
        return self.move("slurm_running", slurm_job_id=job_id)

    def recover_submit(self):
        job_id = self.slurm.recover(self.queue, self.job, self.confirmed, self.check)
        if job_id is not None:
            return self.move("slurm_running", slurm_job_id=job_id)
        submitted_at = self.progress.get("submit_intent_at")
        if not submitted_at:
            # Older workers did not record when they entered the submission window.
            self.progress["submit_intent_at"] = now()
            self.save()
            return "wait"
        if (datetime.now(timezone.utc) - timestamp(submitted_at)).total_seconds() < RECOVERY_GRACE_SECONDS:
            return "wait"
        self.verify_ownership()
        if self.slurm.busy(self.queue, self.progress["node_names"], self.check):
            return "wait"
        job_id = self.slurm.recover(self.queue, self.job, self.confirmed, self.check)
        if job_id is not None:
            return self.move("slurm_running", slurm_job_id=job_id)
        # Never submit again after losing the acknowledgement. Reclaim idle resources.
        return self.move("slurm_done", slurm_done_at=now(), slurm_state=NOT_SUBMITTED,
                         problem="Slurm found no submitted job after the recovery window")

    def slurm_terminal(self):
        result = self.slurm.terminal(self.queue, self.progress["node_names"], self.job, self.progress["slurm_job_id"],
                                     self.confirmed, self.spec, self.check)
        if result is None:
            return "wait"
        # The caller cannot reach the node, and the platform had no way to show
        # what the job printed. Hand back the tail while the run is still ours.
        output = self.slurm.output_tail(self.spec, self.job, self.progress["slurm_job_id"])
        if output:
            result["output"] = output
        result.setdefault("slurm_done_at", now())
        return self.move("slurm_done", **result)

    def settle_then_shrink(self):
        # The provider's shrink takes minutes (the node stays "destroying"); the
        # caller should not wait for it to learn the result. Settle and receipt
        # as soon as the job ends, then keep tearing down under the same lease.
        if not self.progress.get("settled_at") and self.progress.get("slurm_state") != NOT_SUBMITTED:
            try:
                self.cats.update("settle", self.run, self.progress)
            except FinishRejected as exc:
                # A refused settlement must not hold the nodes hostage: the task
                # used to retry the rejection forever while the machines kept
                # billing. Teardown runs anyway, and finish retries the
                # accounting once the release evidence exists.
                LOG.error("%s settle refused, tearing down anyway: %s", self.run["quote_id"], exc)
            else:
                self.progress["settled_at"] = now()
            self.save()
        return self.shrink()

    def shrink(self):
        self.verify_ownership()
        if self.disks() != self.progress.get("volume_ids"):
            raise WorkerError("ECS system disks no longer match persisted ownership")
        if self.slurm.busy(self.queue, self.progress["node_names"], self.check):
            return "wait"
        if self.progress.get("slurm_state") == NOT_SUBMITTED:
            job_id = self.slurm.recover(self.queue, self.job, self.confirmed, self.check)
            if job_id is not None:
                return self.move("slurm_running", slurm_job_id=job_id, slurm_done_at=None, slurm_state="")
        intent = {"shrink_operation": None} if self.progress.get("shrink_operation") else None
        return self.request("shrink_intent", "shrink", "shrink_operation", {
            "queueUUID": self.progress["queue_id"], "nodeUUIDList": self.progress["node_ids"],
        }, intent=intent, rejected="slurm_done", resend="slurm_done")

    def absence(self, with_resources):
        node_ids = set(self.progress.get("node_ids", ()))
        if any(row["queueName"] == self.queue or row["nodeUUID"] in node_ids for row in self.nodes()):
            return False
        if not with_resources:
            if any(self.progress.get(key) for key in ("instance_ids", "volume_ids", "expand_operation", "provision_started_at")):
                raise WorkerError("zero-usage path contains evidence of capacity provisioning")
            return True
        for service, field in (("ecs", "instance_ids"), ("evs", "volume_ids")):
            ids = self.progress.get(field, ())
            if len(ids) != self.spec["nodes"] or len(set(ids)) != len(ids):
                raise WorkerError(f"missing owned {service} resource IDs for release verification")
            for identity in ids:
                if self.cloud.by_id(service, identity, self.check) is not None:
                    return False
        return True

    def retry_shrink(self):
        if self.absence(with_resources=True):
            return self.move("nodes_released")
        return self.shrink()

    def shrunk(self):
        operation = self.progress.get("shrink_operation", "")
        if operation.startswith("recovered-"):
            status = "success"
        else:
            status = self.operation_status("shrink_operation")
        if status in self.cloud.pending:
            # The request is accepted and nothing else of ours may touch the
            # cluster: wait for the provider outside the lease so the next task
            # can create its queue now instead of in five minutes.
            return self.move("shrink_sent")
        if status in FAILED_CLOUD or status == "force_completed":
            return self.retry_shrink()
        if not self.absence(with_resources=True):
            return self.move("shrink_sent")
        return self.move("nodes_released")

    def shrink_settled(self):
        # The shrink request is already accepted; only the provider's destruction
        # is outstanding, and no mutation of ours can shorten it. Entering this
        # phase released the cluster lease, so the next task may create its queue
        # while these nodes finish disappearing.
        operation = self.progress.get("shrink_operation", "")
        if operation.startswith("recovered-"):
            status = "success"
        else:
            status = self.operation_status("shrink_operation")
        if status in self.cloud.pending:
            return "wait"
        if status in FAILED_CLOUD or status == "force_completed":
            # Re-enter the shrink under the lease instead of mutating from here.
            return self.move("slurm_done")
        if not self.absence(with_resources=True):
            return "wait"
        return self.move("nodes_released")

    def delete_empty(self):
        queue = self.queue_record()
        with_resources = bool(self.progress.get("shrink_operation"))
        # Keep the reason this task lost its capacity: the delete-queue request
        # below replaces progress.problem with its own EOP trace, and the caller
        # should not then be told a generic "provider rejected" story.
        if self.progress.get("problem") and not self.progress["problem"].startswith("EOP request ID"):
            self.release_problem = self.progress["problem"]
        if queue is None:
            if not self.absence(with_resources=with_resources):
                return "wait"
            return self.move("delete_intent", queue_delete_operation=self.recovered_operation("delete-queue"))
        self.queue_record(bound=True)
        if not self.absence(with_resources=with_resources):
            return "wait"
        return self.request("delete_intent", "delete_queue", "queue_delete_operation", {"queueUUID": self.progress["queue_id"]},
                            rejected="nodes_released", resend="nodes_released")

    def deleted(self):
        operation = self.progress.get("queue_delete_operation", "")
        if operation.startswith("recovered-"):
            status = "success"
        else:
            status = self.operation_status("queue_delete_operation")
        if status in self.cloud.pending:
            return "wait"
        with_resources = bool(self.progress.get("shrink_operation"))
        if status in FAILED_CLOUD or status == "force_completed":
            if self.queue_record() is not None:
                self.queue_record(bound=True)
                if not self.absence(with_resources):
                    return "wait"
                return self.request("delete_intent", "delete_queue", "queue_delete_operation", {
                    "queueUUID": self.progress["queue_id"]
                }, intent={"queue_delete_operation": None}, rejected="nodes_released", resend="nodes_released")
        if self.queue_record() is not None or not self.absence(with_resources):
            return "wait"
        if not with_resources:
            problem = self.release_problem or "capacity expansion did not provision a node"
            return self.move("rejected", released_at=now(), problem=problem)
        state = self.progress.get("slurm_state")
        code = self.progress.get("slurm_exit_code")
        if state == NOT_SUBMITTED:
            problem = "Slurm found no submitted job after the recovery window"
        elif isinstance(state, str) and isinstance(code, str):
            problem = "" if (state, code) == ("COMPLETED", "0:0") else f"Slurm ended in {state} with exit code {code}"
        else:
            raise WorkerError("released task is missing Slurm terminal evidence")
        if not problem and self.progress.get("slurm_elapsed_seconds", 0) > self.spec["wall_seconds"]:
            problem = "Slurm elapsed time exceeded the quoted wall limit"
        return self.move("released", released_at=now(), problem=problem)


    def finish(self):
        self.cats.update("finish", self.run, self.progress)
        LOG.info("%s %s", self.run["quote_id"], self.progress["phase"])
        return "finish"


def preflight(cloud, slurm):
    status = cloud.status(cloud.probe_job_id, direct)
    if status not in cloud.pending | FAILED_CLOUD | {"success", "force_completed"}:
        raise WorkerError(f"cloud job status preflight returned an unrecognized result: {status}")
    slurm.preflight()


def loop(cats, cloud, slurm, once=False, max_nodes=DEFAULT_MAX_NODES):
    while True:
        try:
            run = cats.claim()
            if run is not None:
                task = Task(cats, cloud, slurm, run, max_nodes=max_nodes)
                deadline = time.monotonic() + CLAIM_SLICE_SECONDS
                while time.monotonic() < deadline:
                    result = task.advance()
                    if result in ("finish", "reconcile"):
                        break
                    if result == "wait":
                        time.sleep(POLL_SECONDS)
            if once:
                return
        except (WorkerError, LeaseError) as exc:
            LOG.warning("%s", exc)
            if once:
                raise
        time.sleep(POLL_SECONDS)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, help="path to operator JSON configuration")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--preflight", action="store_true", help="check cloud job-read and Slurm access")
    mode.add_argument("--once", action="store_true", help="claim at most one task and run one polling slice")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        with open(args.config, encoding="utf-8") as source:
            config = json.load(source)
        token, ak, sk = (os.environ.get(key, "") for key in ("CATS_COMPUTE_WORKER_TOKEN", "CTYUN_AK", "CTYUN_SK"))
        if len(token) < 32 or not ak or not sk:
            raise WorkerError("CATS_COMPUTE_WORKER_TOKEN, CTYUN_AK and CTYUN_SK are required")
        cats = Cats(config["cats_url"], token)
        cloud = Cloud(config["cloud"], ak, sk)
        slurm = Slurm(config["slurm"])
        preflight(cloud, slurm)
        if not args.preflight:
            max_nodes = int(config.get("max_nodes", DEFAULT_MAX_NODES))
            loop(cats, cloud, slurm, args.once, max_nodes=max_nodes)
    except (KeyError, ValueError, TypeError, OSError, WorkerError, LeaseError) as exc:
        LOG.error("%s", exc)
        return 1
    except KeyboardInterrupt:
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
