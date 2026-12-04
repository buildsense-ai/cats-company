"""Submit and inspect the fixed Slurm CPU workload."""

import json
import os
import re
import shlex
import subprocess
from datetime import datetime, timedelta, timezone

from cloud import IO_TIMEOUT, WorkerError, identifier


IMAGE_STORE_DEFAULT = "/home/galaxy/catsco-images"

# Node states no job will ever start on. Everything else (idle, mixed, alloc,
# completing, configuring, powering up) can still accept a queued job, which is
# why submit no longer waits for "idle".
BLOCKED_NODE_STATES = {
    "down", "drain", "drained", "draining", "fail", "failing", "future",
    "invalid", "maint", "not_responding", "power_down", "powered_down", "unknown",
}

class ImageUnavailable(WorkerError):
    """The workload image is not staged where the compute nodes can read it."""


def normalize_image(image):
    """docker://library/python:3.11-slim becomes python:3.11-slim."""
    reference = image[len("docker://"):] if image.startswith("docker://") else image
    return reference[len("library/"):] if reference.startswith("library/") else reference

TERMINAL = {
    "BOOT_FAIL", "CANCELLED", "COMPLETED", "DEADLINE", "FAILED", "NODE_FAIL",
    "OUT_OF_MEMORY", "PREEMPTED", "REVOKED", "TIMEOUT",
}
ACTIVE = {
    "COMPLETING", "CONFIGURING", "PENDING", "POWER_UP_NODE", "REQUEUED", "REQUEUE_FED",
    "REQUEUE_HOLD", "RESIZING", "RUNNING", "SIGNALING", "SPECIAL_EXIT", "STAGE_OUT", "STOPPED", "SUSPENDED",
}
ACCOUNTING = (
    "JobIDRaw%64,JobName%96,Partition%32,Account%128,State%40,ExitCode%20,"
    "ElapsedRaw%20,AllocCPUS%12,ReqMem%32,NodeList%256,End%32"
)
ENV_NAMES = ("PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "SLURM_CONF", "SLURM_CONF_SERVER", "LD_LIBRARY_PATH")


def run_command(argv, script=None):
    env = {key: os.environ[key] for key in ENV_NAMES if key in os.environ}
    env["LC_ALL"] = "C"
    env["TZ"] = "UTC"
    env["SLURM_TIME_FORMAT"] = "%Y-%m-%dT%H:%M:%S"
    try:
        result = subprocess.run(
            argv, input=script or "", capture_output=True, text=True, encoding="utf-8",
            env=env, timeout=IO_TIMEOUT, check=True,
        )
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise WorkerError(f"{argv[0]} failed or timed out") from exc
    return result.stdout


def rows(text, columns):
    result = [tuple(value.strip() for value in line.split("|")) for line in text.splitlines() if line.strip()]
    if any(len(row) != columns for row in result):
        raise WorkerError("unexpected Slurm output format")
    return result


def slurm_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]{0,19}", value):
        raise WorkerError("unexpected Slurm job ID")
    return value


def timestamp(value):
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, ValueError):
        raise WorkerError("missing or invalid confirmation timestamp") from None
    if result.tzinfo is None:
        raise WorkerError("confirmation timestamp requires a timezone")
    return result.astimezone(timezone.utc)


class Slurm:
    def __init__(self, config, run=run_command):
        self.account = identifier(config["account"])
        self.srun = config.get("srun", "/usr/bin/srun")
        if not re.fullmatch(r"/[A-Za-z0-9_./-]+", self.srun):
            raise ValueError("srun must be an absolute path on the compute nodes")
        self.run = run
        self.apptainer = config.get("apptainer", "apptainer")
        if not re.fullmatch(r"[A-Za-z0-9_./-]+", self.apptainer):
            raise ValueError("apptainer must be a command name or absolute path")
        # Compute nodes have no internet, so every docker:// reference has to be
        # resolved against the images an operator staged on the shared disk.
        self.image_store = config.get("image_store", IMAGE_STORE_DEFAULT)
        if not os.path.isabs(self.image_store) or not re.fullmatch(r"[A-Za-z0-9._:/\\-]{2,255}", self.image_store):
            raise ValueError("image_store must be an absolute directory")

    def staged_image(self, image):
        """Map a workload image to the SIF copy the compute nodes can read."""
        if not image:
            return ""
        store = self.image_store.rstrip("/")
        if image.startswith("/"):
            if not image.startswith(store + "/") or not os.path.isfile(image):
                raise ImageUnavailable(f"workload image {image} is not inside {store}")
            return image
        index = self.image_index()
        reference = normalize_image(image)
        entry = index.get(reference)
        if entry is None:
            available = ", ".join(sorted(index)) or "none"
            raise ImageUnavailable(
                f"镜像 {image} 没有预置：计算节点没有外网，只能跑运维放在共享盘上的镜像。"
                f"可用镜像：{available}。"
                "需要 numpy/scipy/pandas/sklearn 时直接用上面列出的科学计算镜像，"
                "不要在命令里 pip install（节点装不了包）；其它镜像请让运维用 "
                "stage-image.sh 预置后再提交。")
        path = os.path.join(store, str(entry.get("sif", "")))
        if not entry.get("sif") or not os.path.isfile(path):
            raise ImageUnavailable(f"staged image {reference} is missing on disk: {path}")
        return path

    def image_index(self):
        path = os.path.join(self.image_store.rstrip("/"), "index.json")
        try:
            with open(path, encoding="utf-8") as source:
                data = json.load(source)
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as exc:
            raise ImageUnavailable(f"cannot read the staged image index: {exc}") from exc
        images = data.get("images") if isinstance(data, dict) else None
        if not isinstance(images, dict):
            raise ImageUnavailable("staged image index has no images map")
        return {str(key): value for key, value in images.items() if isinstance(value, dict)}
    def preflight(self):
        for command in ("sbatch", "sacct", "squeue", "scontrol", "sinfo"):
            self.run([command, "--version"])
        self.run(["sacct", "--local", "--allocations", "--noheader", "--starttime=now-5minutes", "--format=JobIDRaw"])
        self.run(["squeue", "--all", "--noheader", "--format=%i"])

    def readiness(self, queue, names, call):
        """Report whether the task's nodes are usable yet.

        waiting for every node to be "idle" cost about seventy seconds a run: the
        nodes are registered with the scheduler well before they settle, and the
        job could have been queued from that moment. "missing" means the provider
        has not registered them yet; "blocked" means they are registered but in a
        state no job will ever start on.
        """
        out = call(self.run, ["sinfo", "--Node", "--noheader", f"--partition={queue}", "--format=%N|%T"])
        found = dict(rows(out, 2))
        if set(found) - set(names):
            raise WorkerError("Slurm partition contains an unowned node")
        if any(name not in found for name in names):
            return "missing"
        if any(found[name] in BLOCKED_NODE_STATES for name in names):
            return "blocked"
        return "ready"

    def output_tail(self, task, job_name, job_id, limit=4096):
        """Return the last bytes of the job's captured stdout+stderr.

        Slurm writes both streams to <workdir>/slurm-<id>.out. The caller has no
        other way to see what the job printed, so the worker returns the tail
        (errors usually sit at the end) instead of making someone SSH in.
        """
        workload = task.get("workload") or {}
        if not workload:
            return ""
        workdir = workload.get("workdir") or f"/home/galaxy/catsco-runs/{job_name}"
        path = f"{workdir}/slurm-{job_id}.out"
        try:
            with open(path, "rb") as handle:
                handle.seek(0, os.SEEK_END)
                size = handle.tell()
                handle.seek(max(0, size - limit))
                data = handle.read()
        except OSError:
            return ""
        text = data.decode("utf-8", errors="replace")
        if size > limit:
            text = f"…(只显示最后 {limit} 字节)\n" + text
        return text

    def submit(self, queue, names, job_name, task, call):
        count, cpus = task["nodes"], task["logical_cpus"]
        minutes = task["wall_seconds"] // 60
        allocation = [f"--nodes={count}", f"--ntasks={count * cpus}", f"--ntasks-per-node={cpus}", "--cpus-per-task=1"]
        workload = task.get("workload") or {}
        if workload:
            workdir = workload.get("workdir") or f"/home/galaxy/catsco-runs/{job_name}"
            # Resolve here as well as in the prepare phase: the workload spec lives
            # on the server, so a re-claimed task (worker restart, lease handover)
            # would otherwise be submitted with the raw docker:// reference and
            # fail at pull time — which is exactly what one job did.
            image = workload.get("image") or ""
            if image:
                image = self.staged_image(image)
            inner = ["/bin/sh", "-lc", workload["command"]]
            if image:
                inner = [self.apptainer, "exec", "--cleanenv", "--bind", workdir, image, *inner]
            command = [self.srun, f"--account={self.account}", "--exact", "--kill-on-bad-exit=1", *allocation, *inner]
            script = ("#!/bin/sh\nset -eu\nmkdir -p " + shlex.quote(workdir) +
                      "\ncd " + shlex.quote(workdir) + "\nexec " + shlex.join(command) + "\n")
            output, chdir = f"{workdir}/slurm-%j.out", workdir
        else:
            command = [self.srun, f"--account={self.account}", "--exact", "--kill-on-bad-exit=1", *allocation, "/usr/bin/awk",
                       "BEGIN { x=1; for (i=0; i<1000000; i++) x=(x*48271)%2147483647; print x }"]
            script = "#!/bin/sh\nset -eu\nexec " + shlex.join(command) + "\n"
            output, chdir = "/dev/null", "/tmp"
        out = call(self.run, [
            "sbatch", "--parsable", f"--partition={queue}", f"--nodelist={','.join(names)}", f"--account={self.account}",
            f"--job-name={job_name}", "--export=NIL", "--no-requeue", *allocation,
            f"--mem={task['memory_mib']}M", f"--time={minutes}", f"--deadline=now+{minutes + 2}minutes",
            f"--chdir={chdir}", f"--output={output}", f"--error={output}",
        ], script)
        job_id, separator, cluster = out.strip().partition(";")
        if separator:
            identifier(cluster)
        return slurm_id(job_id)

    def accounting(self, job_name, confirmed_at, call, job_id=None):
        start = (timestamp(confirmed_at) - timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%S")
        query = f"--jobs={slurm_id(job_id)}" if job_id else f"--name={job_name}"
        result = call(self.run, [
            "sacct", "--local", "--allocations", "--duplicates", "--noheader", "--parsable2", query,
            f"--starttime={start}", f"--format={ACCOUNTING}",
        ])
        return rows(result, 11)

    def recover(self, queue, job_name, confirmed_at, call):
        out = call(self.run, ["squeue", "--all", "--noheader", f"--name={job_name}", "--format=%i|%j|%P|%a"])
        live = rows(out, 4)
        history = [row[:4] for row in self.accounting(job_name, confirmed_at, call)]
        ids = set()
        for job_id, name, partition, account in live + history:
            if (name, partition, account) != (job_name, queue, self.account):
                raise WorkerError("Slurm recovery found conflicting job identity")
            ids.add(slurm_id(job_id))
        if len(ids) > 1:
            raise WorkerError("Slurm recovery found multiple job IDs")
        return next(iter(ids), None)

    def terminal(self, queue, names, job_name, job_id, confirmed_at, task, call):
        history = self.accounting(job_name, confirmed_at, call, job_id=job_id)
        if not history:
            return None
        if len(history) != 1:
            raise WorkerError("Slurm accounting does not uniquely identify the task job")
        record = history[0]
        state, exit_code, elapsed, cpus, memory, hostlist, ended_at = record[4:]
        # slurmdbd can record a step before it receives the parent job metadata.
        if record[:4] == (job_id, "allocation", "", self.account) and memory == "0":
            return None
        if record[:4] != (job_id, job_name, queue, self.account):
            raise WorkerError("Slurm accounting does not uniquely identify the task job")
        state = state.split(maxsplit=1)[0] if state else ""
        if state in ACTIVE:
            return None
        if state not in TERMINAL or not re.fullmatch(r"[0-9]+:[0-9]+", exit_code):
            raise WorkerError("Slurm accounting did not verify terminal state and exit code")
        if not elapsed.isdecimal() or not cpus.isdecimal():
            raise WorkerError("Slurm accounting did not report elapsed time and CPU allocation")
        expanded = []
        if hostlist not in ("", "None assigned", "(null)", "None", "Unknown"):
            if not re.fullmatch(r"[A-Za-z0-9_.\[\],-]+", hostlist) or hostlist.startswith("-"):
                raise WorkerError("Slurm returned an invalid node list")
            out = call(self.run, ["scontrol", "show", "hostnames", hostlist])
            expanded = [identifier(node.strip()) for node in out.splitlines() if node.strip()]
            if not expanded or len(expanded) != len(set(expanded)) or set(expanded) - set(names):
                raise WorkerError("Slurm accounting lists nodes outside the task allocation")
        if state == "COMPLETED" and exit_code == "0:0":
            if set(expanded) != set(names) or int(cpus) < task["nodes"] * task["logical_cpus"]:
                raise WorkerError("successful Slurm job did not use the quoted allocation")
            if not self.memory_satisfies(memory, task):
                raise WorkerError("successful Slurm job did not account for the requested memory")
        result = dict(slurm_state=state, slurm_exit_code=exit_code, slurm_elapsed_seconds=int(elapsed),
                      slurm_allocated_cpus=int(cpus), slurm_requested_memory=memory, slurm_node_list=expanded)
        if ended_at not in ("", "Unknown", "None", "N/A"):
            try:
                ended = datetime.strptime(ended_at, "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
            except ValueError:
                raise WorkerError("Slurm accounting reported an invalid end time") from None
            if ended < timestamp(confirmed_at).replace(microsecond=0) or ended > datetime.now(timezone.utc) + timedelta(seconds=5):
                raise WorkerError("Slurm accounting end time is outside the task window")
            result["slurm_done_at"] = ended.isoformat().replace("+00:00", "Z")
        return result

    @staticmethod
    def memory_satisfies(value, task):
        match = re.fullmatch(r"([0-9]+(?:\.[0-9]+)?)([KMGTP])([cn]?)", value)
        if not match:
            return False
        quantity, unit, scope = match.groups()
        kib = float(quantity) * 1024 ** "KMGTP".index(unit)
        if scope == "c":
            kib *= task["logical_cpus"]
        return kib >= task["memory_mib"] * 1024

    def busy(self, queue, names, call):
        for scope in (f"--nodelist={','.join(names)}", f"--partition={queue}"):
            out = call(self.run, ["squeue", "--all", "--noheader", "--states=all", scope, "--format=%i|%T"])
            if any(state not in TERMINAL for _, state in rows(out, 2)):
                return True
        return False
