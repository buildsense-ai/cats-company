import re
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("release_gate", ROOT / "deploy/check-prod-release.py")
GATE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(GATE)


class DeployProdWorkflowTest(unittest.TestCase):
    def test_prod_synchronizes_recruiting_config_from_stdin(self):
        workflow = (ROOT / ".github/workflows/deploy-prod.yml").read_text(encoding="utf-8")
        self.assertIn("CATSCO_RECRUITING_CONFIG: ${{ secrets.CATSCO_RECRUITING_CONFIG }}", workflow)
        self.assertIn('if [ -n "$CATSCO_RECRUITING_CONFIG" ]; then', workflow)
        self.assertIn('printf \'%s\' "$CATSCO_RECRUITING_CONFIG" |', workflow)
        self.assertIn("compose/sync-recruiting-env.py", workflow)

        with tempfile.TemporaryDirectory() as directory:
            env_file = Path(directory) / "prod.env"
            source = "IMAGE_TAG=current\nCATSCO_RECRUITING_ADMINS=old\n"
            env_file.write_text(source, encoding="utf-8")
            command = [sys.executable, str(ROOT / "deploy/sync-recruiting-env.py"), str(env_file)]
            openings = [{"id": "user-growth", "title": "Growth Builder's Internship"}]
            bad = subprocess.run(command, input=json.dumps({"openings": openings, "admins": []}).encode(), capture_output=True)
            self.assertNotEqual(bad.returncode, 0)
            self.assertEqual(env_file.read_text(encoding="utf-8"), source)
            admins = ["mentor@example.com", "recruiter"]
            good = subprocess.run(command, input=json.dumps({"openings": openings, "admins": admins}).encode(), capture_output=True)
            self.assertEqual(good.returncode, 0, good.stderr.decode())
            contents = env_file.read_text(encoding="utf-8")
            self.assertIn("IMAGE_TAG=current\n", contents)
            self.assertEqual(contents.count("CATSCO_RECRUITING_ADMINS="), 1)
            self.assertIn("CATSCO_RECRUITING_ADMINS='mentor@example.com,recruiter'\n", contents)
            value = next(line for line in contents.splitlines() if line.startswith("CATSCO_RECRUITING_OPENINGS="))
            self.assertEqual(json.loads(value.split("=", 1)[1][1:-1]), openings)

    def test_prod_requires_both_upstream_workflows_before_using_deployment_secrets(self):
        workflow = (ROOT / ".github/workflows/deploy-prod.yml").read_text(encoding="utf-8")
        # Only CI triggers production; the test deployment is waited for by the
        # gate. Triggering from both produced a racing extra run that skipped
        # the rollout while looking successful.
        self.assertIn('workflows: ["CI"]', workflow)
        self.assertNotIn("Deploy Docker Test", workflow.split("jobs:", 1)[0])
        self.assertIn('branches: ["main"]', workflow)
        self.assertIn('actions: read', workflow)
        self.assertIn('github.event.workflow_run.head_repository.full_name == github.repository', workflow)
        self.assertIn("needs: release-gate", workflow)
        self.assertIn("if: ${{ needs.release-gate.outputs.ready == 'true' }}", workflow)
        self.assertEqual(workflow.count("run: python3 deploy/check-prod-release.py"), 2)
        self.assertIn("IMAGE_TAG: ${{ needs.release-gate.outputs.revision }}", workflow)
        self.assertIn("ref: ${{ needs.release-gate.outputs.revision }}", workflow)
        # Only ready deployment jobs serialize; unrelated failed/PR completions
        # must not cancel production or displace its pending job.
        self.assertNotIn("\nconcurrency:", workflow)
        self.assertIn("cancel-in-progress: false", workflow)
        self.assertNotIn("cancel-in-progress: true", workflow)
        self.assertIn("run-name: Deploy production ${{ github.event.workflow_run.head_sha }}", workflow)
        self.assertEqual(workflow.count("python3 deploy/check-xiaoba-client-compat.py --mode stable-release"), 2)
        self.assertIn("Require a released compatible XiaoBa client", workflow)
        self.assertIn("Recheck released XiaoBa client compatibility", workflow)
        self.assertIn("if: ${{ failure() && steps.deploy.outcome == 'failure' }}", workflow)
        for name in ("Checkout tested revision", "Prepare SSH key", "Upload prod stack files", "Deploy prod stack"):
            step = workflow.split(f"- name: {name}\n", 1)[1].split("\n      - name:", 1)[0]
            self.assertIn("if: steps.gate.outputs.ready == 'true'", step)

    def test_release_gate_waits_for_the_slower_workflow(self):
        # A skipped rollout used to leave the workflow green with production on
        # an older revision, so the gate must wait and any skip must be loud.
        workflow = (ROOT / ".github/workflows/deploy-prod.yml").read_text(encoding="utf-8")
        self.assertIn("RELEASE_GATE_TIMEOUT_SECONDS: \"1800\"", workflow)
        self.assertIn("RELEASE_GATE_POLL_SECONDS: \"20\"", workflow)
        # The post-queue recheck must stay short; the approval already happened.
        self.assertIn("RELEASE_GATE_TIMEOUT_SECONDS: \"60\"", workflow)
        self.assertIn("if: ${{ steps.gate.outputs.ready != 'true' }}", workflow)
        self.assertIn("::warning::Production deployment skipped", workflow)
        self.assertIn("GITHUB_STEP_SUMMARY", workflow)

    def test_prod_gate_reads_the_protocol_enablement_variable(self):
        # A protocol that is declared but not switched on must not freeze every
        # deployment, so both gate invocations read the enablement variable.
        workflow = (ROOT / ".github/workflows/deploy-prod.yml").read_text(encoding="utf-8")
        self.assertEqual(
            workflow.count("CATSCO_XIAOBA_RUNTIME_V2_ENABLED: ${{ vars.CATSCO_XIAOBA_RUNTIME_V2_ENABLED }}"),
            2,
        )

    def test_prod_deploy_uses_noninteractive_sudo_for_root_owned_state(self):
        workflow = (ROOT / ".github/workflows/deploy-prod.yml").read_text(
            encoding="utf-8"
        )

        for script in ("sync-vapid-env.py", "sync-stt-env.py", "sync-worker-project-env.py", "sync-shimo-env.py", "sync-shimo-worker-env.py"):
            self.assertIn(
                f'"sudo -n python3 ${{PROD_STACK_ROOT}}/compose/{script}',
                workflow,
            )

        self.assertIn(
            'sudo -n -E "$root/compose/remote-build-source.sh" "$root" "$revision" "$owner"',
            workflow,
        )
        self.assertIn(
            'sudo -n -E "$root/compose/remote-deploy.sh" "$root" "$revision"',
            workflow,
        )
        self.assertIn(
            'sudo -n -E bash ${PROD_STACK_ROOT}/compose/remote-rollback.sh',
            workflow,
        )
        self.assertIn(
            'sudo -n bash ${PROD_STACK_ROOT}/compose/remote-status.sh',
            workflow,
        )
        self.assertIn("SHIMO_WORKER_ENABLED", workflow)
        self.assertIn("Shimo Worker enablement requires actor, Worker, and session secrets", workflow)

    def test_prod_deploy_installs_and_starts_worker_release_prune_timer(self):
        workflow = (ROOT / ".github/workflows/deploy-prod.yml").read_text(
            encoding="utf-8"
        )
        self.assertIn(
            'deploy/prod/systemd/catsco-worker-release-prune.service', workflow
        )
        self.assertIn(
            'deploy/prod/systemd/catsco-worker-release-prune.timer', workflow
        )
        self.assertIn(
            'systemctl enable --now catsco-worker-release-prune.timer', workflow
        )

    def test_prod_deploy_repairs_cloud_worker_timeout_route_on_both_domains(self):
        workflow = (ROOT / ".github/workflows/deploy-prod.yml").read_text(
            encoding="utf-8"
        )
        self.assertIn("ensure-cloud-worker-nginx.sh", workflow)
        self.assertIn("ensure-shimo-login-nginx.sh", workflow)
        self.assertIn("update-nginx-shimo-login.py", workflow)
        self.assertIn(
            'sudo -n "$root/compose/ensure-shimo-login-nginx.sh" /etc/nginx/sites-available/catscompany-app "$root/env/prod.env"',
            workflow,
        )
        for route in (
            "/etc/nginx/sites-available/catscompany-app:app.catsco.cc",
            "/etc/nginx/sites-available/catscompany-api:api.catsco.cc",
            "/etc/nginx/sites-available/catscompany-app-cn:app.catsco.cn",
            "/etc/nginx/sites-available/catscompany-api-cn:api.catsco.cn",
        ):
            self.assertIn(route, workflow)

    def test_prod_deploy_script_survives_stdin_reading_children(self):
        # The deploy body reaches the host through `ssh ... bash -s`, so any
        # child that inherits and reads stdin swallows the rest of the script.
        # `docker compose exec` does exactly that: before this guard, every
        # command after it - including the host Nginx reconciliation that adds
        # the Shimo login WebSocket route - silently stopped running.
        workflow = (ROOT / ".github/workflows/deploy-prod.yml").read_text(
            encoding="utf-8"
        )
        self.assertIn("""bash -s" <<'EOF'""", workflow)
        script = (ROOT / "deploy/prod/remote-deploy.sh").read_text(encoding="utf-8")
        exec_lines = [
            line
            for line in script.splitlines()
            if not line.lstrip().startswith("#")
            and "compose" in line
            and re.search(r"\bexec\b", line)
        ]
        self.assertTrue(exec_lines, "expected the deploy to exec in a container")
        for line in exec_lines:
            self.assertRegex(line, r"<\s*/dev/null\s*$")

    def run_mock_rollout(self, health_ready=True, exec_status=0):
        script = (ROOT / "deploy/prod/remote-deploy.sh").read_text(encoding="utf-8")
        functions = script.split('if [ -z "$revision" ]; then', 1)[0]
        rollout = 'cd "$compose_dir"' + script.split('\ncd "$compose_dir"', 1)[1]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "compose").mkdir()
            (root / "env").mkdir()
            (root / "env/prod.env").write_text("", encoding="utf-8")
            mocks = r'''
compose() {
  shift 4
  echo "compose $*" >&2
  case "$1" in
    exec) return "$MOCK_EXEC_STATUS" ;;
    logs) echo "server startup diagnostic" >&2 ;;
    ps) echo '"Health":"healthy"' ;;
  esac
}
curl() { echo "api health probe" >&2; return "$MOCK_HEALTH_STATUS"; }
sleep() { :; }
'''
            result = subprocess.run(
                ["bash", "-c", functions + mocks + rollout, "rollout-test", str(root), "revision"],
                env={**os.environ, "SKIP_IMAGE_PULL": "1", "MOCK_EXEC_STATUS": str(exec_status),
                     "MOCK_HEALTH_STATUS": "0" if health_ready else "1"},
                capture_output=True, text=True, timeout=10,
            )
            return result

    def test_locked_schema_leaves_current_release_and_skips_rollback(self):
        self.check_pre_switch_failure(pull_fails=False)

    def test_image_pull_failure_leaves_current_release_and_skips_rollback(self):
        self.check_pre_switch_failure(pull_fails=True)

    def check_pre_switch_failure(self, pull_fails):
        script = ROOT / "deploy/prod/remote-deploy.sh"
        rollback = ROOT / "deploy/prod/remote-rollback.sh"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "compose").mkdir()
            (root / "compose/docker-compose.yml").touch()
            (root / "env").mkdir()
            prod_env = "OC_DB_DRIVER=postgres\nIMAGE_TAG=current\n"
            (root / "env/prod.env").write_text(prod_env, encoding="utf-8")
            (root / "CURRENT_REVISION").write_text("current\n", encoding="utf-8")
            (root / "PREVIOUS_REVISION").write_text("previous\n", encoding="utf-8")
            (root / "ROLLOUT_ATTEMPT").write_text("old-attempt\n", encoding="utf-8")
            (root / "compose/sync-artifact-node-env.py").touch()
            (root / "bin").mkdir()
            (root / "bin/dreamina").touch(mode=0o755)
            login = root / "data/dreamina-home/.local/share/dreamina/byted_cli_user_token.json"
            login.parent.mkdir(parents=True)
            login.touch()
            # Do not let the fixture transfer ownership to the production UID,
            # including on CI runners with passwordless sudo.
            for name, status in (("sudo", 1), ("chown", 0)):
                stub = root / name
                stub.write_text(f"#!/usr/bin/env bash\nexit {status}\n", encoding="utf-8")
                stub.chmod(0o755)
            compose = root / "docker-compose"
            compose.write_text(
                '#!/usr/bin/env bash\nprintf "%s %s\\n" "${IMAGE_TAG:-}" "$*" >> "$MOCK_CALLS"\n'
                'shift 4\ncase "$1" in\n'
                '  run) exit "$MOCK_FAIL_SCHEMA" ;;\n'
                '  pull) [ "$#" -eq 2 ] && exit 0; exit 42 ;;\n'
                '  *) exit 1 ;;\nesac\n',
                encoding="utf-8",
            )
            compose.chmod(0o755)
            calls = root / "calls"
            runtime = {**os.environ, "PATH": f"{root}:{os.environ['PATH']}",
                       "SKIP_IMAGE_PULL": "0" if pull_fails else "1", "MOCK_CALLS": str(calls),
                       "MOCK_FAIL_SCHEMA": "0" if pull_fails else "1"}
            deploy = subprocess.run(["bash", str(script), str(root), "candidate", "new-attempt"],
                                    env=runtime, capture_output=True, text=True, timeout=10)
            self.assertNotEqual(deploy.returncode, 0)
            if pull_fails:
                self.assertEqual(deploy.returncode, 42, deploy.stderr)
            else:
                self.assertIn("running stack was not replaced", deploy.stderr)
            result = subprocess.run(["bash", str(rollback), str(root), "new-attempt"],
                                    env=runtime, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("leaving the running stack alone", result.stdout)
            commands = calls.read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(commands), 3 if pull_fails else 1)
            preflight = commands[1] if pull_fails else commands[0]
            self.assertRegex(preflight, r"^candidate .* run --rm --no-deps -T server .*--prepare-postgres-schema$")
            if pull_fails:
                self.assertRegex(commands[-1], r"prod\.env\.candidate\.\S+ pull server dreamina-worker web website$")
            self.assertEqual(list((root / "env").iterdir()), [root / "env/prod.env"])
            self.assertEqual((root / "ROLLOUT_ATTEMPT").read_text(encoding="utf-8"), "old-attempt\n")
            self.assertEqual((root / "env/prod.env").read_text(encoding="utf-8"), prod_env)
            self.assertEqual((root / "CURRENT_REVISION").read_text(encoding="utf-8"), "current\n")
            self.assertEqual((root / "PREVIOUS_REVISION").read_text(encoding="utf-8"), "previous\n")

    def test_rollout_waits_for_api_before_entering_server(self):
        result = self.run_mock_rollout()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertLess(result.stderr.index("api health probe"), result.stderr.index("compose exec"))
        self.assertNotIn("server startup diagnostic", result.stderr)

    def test_rollout_preserves_exec_failure_and_captures_server_logs(self):
        result = self.run_mock_rollout(exec_status=127)
        self.assertEqual(result.returncode, 127, result.stderr)
        self.assertIn("capturing container logs before rollback", result.stderr)
        self.assertIn("server startup diagnostic", result.stderr)

    def test_unready_server_is_not_entered_and_its_logs_are_captured(self):
        result = self.run_mock_rollout(health_ready=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("compose exec", result.stderr)
        self.assertIn("server startup diagnostic", result.stderr)

    def test_prod_deploy_does_not_recreate_web_after_api_recreation(self):
        # The web nginx config resolves the API container per request through
        # the Docker DNS resolver, so a second web recreate would only add
        # another multi-second 502 window to every deploy.
        script = (ROOT / "deploy/prod/remote-deploy.sh").read_text(encoding="utf-8")
        self.assertNotIn("--force-recreate", script)
        self.assertIn('wait_for_health "api" "$health_api"', script)
        self.assertIn('wait_for_health "web" "$health_web"', script)

    def test_prod_deploy_waits_for_the_dreamina_worker(self):
        # A one-shot `compose ps` snapshot raced the worker's boot once the
        # rest of the rollout got fast enough (the 2026-09-18 deploy failed
        # and rolled back). The worker now gets a bounded wait.
        script = (ROOT / "deploy/prod/remote-deploy.sh").read_text(encoding="utf-8")
        self.assertIn("wait_for_worker_health()", script)
        self.assertIn("wait_for_worker_health dreamina-worker", script)
        self.assertNotIn('echo "Dreamina worker is not healthy"', script)

    def test_deploy_hands_the_shimo_session_mount_to_the_worker_user(self):
        # The Shimo worker image runs as uid/gid 1000.  When the deploy only
        # ran `mkdir`, the container could read the session mount but never
        # write it, so every finished Shimo login failed to persist with a
        # silently swallowed EACCES.
        script = (ROOT / "deploy/prod/remote-deploy.sh").read_text(encoding="utf-8")
        self.assertIn('shimo_state_dir="$root/data/shimo-sessions"', script)
        self.assertIn("chown -R \"$shimo_state_uid:$shimo_state_gid\" \"$shimo_state_dir\"", script)
        self.assertIn("chmod 700 \"$shimo_state_dir\"", script)
        self.assertIn("shimo_state_uid=1000", script)


    def write_executable(self, path, content):
        path.write_text(content, encoding="utf-8")
        path.chmod(0o755)

    def env_map(self, path):
        values = {}
        for line in Path(path).read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                key, _, value = line.partition("=")
                values[key] = value
        return values

    def test_prod_compose_uses_per_service_image_tags(self):
        compose = (ROOT / "deploy/prod/docker-compose.yml").read_text(encoding="utf-8")
        for image in (
            "cats-company-server:${SERVER_IMAGE_TAG:-${IMAGE_TAG}}",
            "cats-company-dreamina-worker:${DREAMINA_IMAGE_TAG:?DREAMINA_IMAGE_TAG is required}",
            "cats-company-shimo-worker:${SHIMO_WORKER_IMAGE_TAG:-${IMAGE_TAG}}",
            "cats-company-web:${WEB_IMAGE_TAG:-${IMAGE_TAG}}",
            "cats-company-website:${WEBSITE_IMAGE_TAG:-${IMAGE_TAG}}",
        ):
            self.assertIn(image, compose)

    def test_prod_deploy_reuses_unchanged_service_tags(self):
        script = ROOT / "deploy/prod/remote-deploy.sh"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "compose").mkdir()
            (root / "compose/docker-compose.yml").touch()
            (root / "compose/sync-artifact-node-env.py").touch()
            (root / "env").mkdir()
            (root / "env/prod.env").write_text(
                "GHCR_REGISTRY=ghcr.io\n"
                "GHCR_OWNER=buildsense-ai\n"
                "OC_DB_DRIVER=postgres\n"
                "IMAGE_TAG=oldrelease\n"
                "DREAMINA_IMAGE_TAG=oldrelease\n"
                "SHIMO_WORKER_IMAGE_TAG=oldshimo\n"
                "WEB_IMAGE_TAG=olderweb\n"
                "WEBSITE_IMAGE_TAG=oldwebsite\n",
                encoding="utf-8",
            )
            (root / "CURRENT_REVISION").write_text("oldrelease\n", encoding="utf-8")
            (root / "bin").mkdir()
            (root / "bin/dreamina").touch(mode=0o755)
            login = root / "data/dreamina-home/.local/share/dreamina/byted_cli_user_token.json"
            login.parent.mkdir(parents=True)
            login.touch()
            self.write_executable(root / "sudo", "#!/usr/bin/env bash\nexit 1\n")
            self.write_executable(root / "chown", "#!/usr/bin/env bash\nexit 0\n")
            self.write_executable(
                root / "docker",
                "#!/usr/bin/env bash\n"
                "image=\"\"\n"
                "for arg in \"$@\"; do image=\"$arg\"; done\n"
                "case \"$image\" in\n"
                "  */cats-company-server:candidate|*/cats-company-server:oldrelease) echo '[\"layers-server\"] {\"Env\":[]}' ;;\n"
                "  */cats-company-dreamina-worker:candidate) echo '[\"layers-dreamina-new\"] {\"Env\":[]}' ;;\n"
                "  */cats-company-dreamina-worker:oldrelease) echo '[\"layers-dreamina-old\"] {\"Env\":[]}' ;;\n"
                "  */cats-company-shimo-worker:candidate|*/cats-company-shimo-worker:oldshimo) echo '[\"layers-shimo\"] {\"Env\":[]}' ;;\n"
                "  */cats-company-web:candidate|*/cats-company-web:olderweb) echo '[\"layers-web\"] {\"Env\":[]}' ;;\n"
                "  *) echo \"No such image: $image\" >&2; exit 1 ;;\n"
                "esac\n",
            )
            self.write_executable(
                root / "docker-compose",
                "#!/usr/bin/env bash\n"
                "printf '%s\\n' \"$*\" >> \"$MOCK_CALLS\"\n"
                "env_file=\"\"\n"
                "prev=\"\"\n"
                "for arg in \"$@\"; do\n"
                "  if [ \"$prev\" = \"--env-file\" ]; then env_file=\"$arg\"; fi\n"
                "  prev=\"$arg\"\n"
                "done\n"
                "shift 4\n"
                "case \"$1\" in\n"
                "  up) if [ -n \"${MOCK_UP_ENV:-}\" ]; then cp \"$env_file\" \"$MOCK_UP_ENV\"; fi; exit 0 ;;\n"
                "  ps) echo '\"Health\":\"healthy\"'; exit 0 ;;\n"
                "  *) exit 0 ;;\n"
                "esac\n",
            )
            self.write_executable(root / "curl", "#!/usr/bin/env bash\nexit 0\n")
            calls = root / "calls"
            up_env = root / "up.env"
            runtime = {
                **os.environ,
                "PATH": f"{root}:{os.environ['PATH']}",
                "SKIP_IMAGE_PULL": "1",
                "GHCR_OWNER": "buildsense-ai",
                "GHCR_USERNAME": "",
                "GHCR_TOKEN": "",
                "MOCK_CALLS": str(calls),
                "MOCK_UP_ENV": str(up_env),
            }
            result = subprocess.run(
                ["bash", str(script), str(root), "candidate"],
                env=runtime, capture_output=True, text=True, timeout=10,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            expected = {
                "IMAGE_TAG": "candidate",
                "SERVER_IMAGE_TAG": "oldrelease",
                "DREAMINA_IMAGE_TAG": "candidate",
                "SHIMO_WORKER_IMAGE_TAG": "oldshimo",
                "WEB_IMAGE_TAG": "olderweb",
                "WEBSITE_IMAGE_TAG": "candidate",
            }
            for path in (root / "env/prod.env", up_env):
                values = self.env_map(path)
                self.assertEqual(values["GHCR_OWNER"], "buildsense-ai")
                for key, value in expected.items():
                    self.assertEqual(values[key], value, path)
            self.assertIn(
                "server/creation-review: image layers/config unchanged (oldrelease); reusing existing tag",
                result.stderr,
            )
            self.assertIn(
                "effective image tags: server=oldrelease dreamina-worker=candidate shimo-worker=oldshimo web=olderweb website=candidate",
                result.stderr,
            )

    def test_prod_rollback_resets_per_service_image_tags(self):
        rollback = ROOT / "deploy/prod/remote-rollback.sh"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "compose").mkdir()
            (root / "compose/docker-compose.yml").touch()
            (root / "env").mkdir()
            env_file = root / "env/prod.env"
            env_file.write_text(
                "GHCR_REGISTRY=ghcr.io\n"
                "GHCR_OWNER=buildsense-ai\n"
                "IMAGE_TAG=newrelease\n"
                "SERVER_IMAGE_TAG=newrelease\n"
                "DREAMINA_IMAGE_TAG=newrelease\n"
                "SHIMO_WORKER_IMAGE_TAG=newrelease\n"
                "WEB_IMAGE_TAG=newrelease\n"
                "WEBSITE_IMAGE_TAG=newrelease\n",
                encoding="utf-8",
            )
            (root / "CURRENT_REVISION").write_text("newrelease\n", encoding="utf-8")
            (root / "PREVIOUS_REVISION").write_text("oldrelease\n", encoding="utf-8")
            (root / "ROLLOUT_ATTEMPT").write_text("new-attempt\n", encoding="utf-8")
            self.write_executable(root / "docker", "#!/usr/bin/env bash\nexit 0\n")
            self.write_executable(
                root / "docker-compose",
                "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >> \"$MOCK_CALLS\"\nexit 0\n",
            )
            self.write_executable(root / "curl", "#!/usr/bin/env bash\nexit 0\n")
            calls = root / "calls"
            runtime = {
                **os.environ,
                "PATH": f"{root}:{os.environ['PATH']}",
                "SKIP_IMAGE_PULL": "1",
                "MOCK_CALLS": str(calls),
            }
            result = subprocess.run(
                ["bash", str(rollback), str(root), "new-attempt"],
                env=runtime, capture_output=True, text=True, timeout=10,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            values = self.env_map(env_file)
            for key in (
                "IMAGE_TAG", "SERVER_IMAGE_TAG", "DREAMINA_IMAGE_TAG",
                "SHIMO_WORKER_IMAGE_TAG", "WEB_IMAGE_TAG", "WEBSITE_IMAGE_TAG",
            ):
                self.assertEqual(values[key], "oldrelease", key)
            self.assertEqual((root / "CURRENT_REVISION").read_text(encoding="utf-8").strip(), "oldrelease")
            self.assertIn("rolled back production stack to revision oldrelease", result.stdout)


class ProdReleaseGateTest(unittest.TestCase):
    revision = "a" * 40
    repository = "buildsense-ai/cats-company"

    def run_record(self, run_id, **changes):
        return {
            "id": run_id, "run_attempt": 1, "head_sha": self.revision,
            "head_branch": "main", "head_repository": {"full_name": self.repository},
            "event": "push", "status": "completed", "conclusion": "success",
            "updated_at": "2026-10-20T01:00:00Z", **changes,
        }

    def decision(self, trigger, runs, main_revision=None):
        return GATE.release_decision(trigger, self.repository, main_revision or self.revision, runs)[0]

    def test_either_completion_order_releases_only_after_both_pass(self):
        for first, last in (("ci.yml", "deploy-test.yml"), ("deploy-test.yml", "ci.yml")):
            with self.subTest(first=first):
                a, b = self.run_record(10), self.run_record(20, status="in_progress", conclusion=None)
                runs = {first: [a], last: [b]}
                self.assertFalse(self.decision(a, runs))
                b.update(status="completed", conclusion="success")
                self.assertTrue(self.decision(b, runs))

    def test_same_second_completion_does_not_lose_the_release(self):
        ci, test = self.run_record(10), self.run_record(20)
        runs = {"ci.yml": [ci], "deploy-test.yml": [test]}
        # Both can queue; the serialized second gate uses the actual deployment
        # step to suppress the duplicate, rather than guessing timestamp order.
        self.assertTrue(self.decision(ci, runs))
        self.assertTrue(self.decision(test, runs))

    def test_any_non_success_or_missing_workflow_blocks_release(self):
        trigger = self.run_record(20)
        for state in ("failure", "cancelled", "skipped", "timed_out", None):
            with self.subTest(state=state):
                runs = {"ci.yml": [self.run_record(10, conclusion=state)], "deploy-test.yml": [trigger]}
                self.assertFalse(self.decision(trigger, runs))
        self.assertFalse(self.decision(trigger, {"deploy-test.yml": [trigger]}))

    def test_latest_run_failure_cannot_be_hidden_by_old_success(self):
        trigger = self.run_record(20)
        runs = {"ci.yml": [self.run_record(10), self.run_record(30, conclusion="failure")], "deploy-test.yml": [trigger]}
        self.assertFalse(self.decision(trigger, runs))

    def test_unrelated_sha_pr_branch_or_fork_cannot_approve_release(self):
        trigger = self.run_record(20)
        for changes in ({"head_sha": "b" * 40}, {"event": "pull_request"},
                        {"head_branch": "feature"}, {"head_repository": {"full_name": "fork/cats-company"}},
                        {"head_repository": None}):
            with self.subTest(changes=changes):
                runs = {"ci.yml": [self.run_record(10, **changes)], "deploy-test.yml": [trigger]}
                self.assertFalse(self.decision(trigger, runs))
                self.assertFalse(self.decision(self.run_record(20, **changes), runs))

    def test_new_main_revision_prevents_historical_manual_run_rollback(self):
        trigger = self.run_record(20, event="workflow_dispatch")
        runs = {"ci.yml": [self.run_record(10)], "deploy-test.yml": [trigger]}
        self.assertTrue(self.decision(trigger, runs))
        self.assertFalse(self.decision(trigger, runs, "b" * 40))

    def test_stale_completion_after_rerun_or_new_run_does_not_release(self):
        old = self.run_record(20)
        for replacement in (self.run_record(20, run_attempt=2), self.run_record(30)):
            runs = {"ci.yml": [self.run_record(10)], "deploy-test.yml": [replacement]}
            self.assertFalse(self.decision(old, runs))
            self.assertTrue(self.decision(replacement, runs))

    def test_successful_skipped_gate_is_not_a_successful_deployment(self):
        job = {"name": "deploy-prod", "status": "completed", "conclusion": "success", "steps": []}
        self.assertFalse(GATE.deployed_job([job]))
        job["steps"] = [{"name": "Deploy prod stack", "conclusion": "skipped"}]
        self.assertFalse(GATE.deployed_job([job]))
        job["steps"][0]["conclusion"] = "success"
        self.assertTrue(GATE.deployed_job([job]))
        job["conclusion"] = "failure"
        self.assertFalse(GATE.deployed_job([job]))

    def test_serialized_gate_suppresses_only_an_actual_prior_release(self):
        prior = self.run_record(90, event="workflow_run", display_title=f"Deploy production {self.revision}")
        current = {**prior, "id": 100}
        with patch.dict(os.environ, {"GITHUB_RUN_ID": "100"}), \
             patch.object(GATE, "workflow_runs", return_value=[current, prior]), \
             patch.object(GATE, "github_get") as get:
            get.return_value = {"jobs": [{"name": "deploy-prod", "status": "completed", "conclusion": "success",
                                         "steps": [{"name": "Deploy prod stack", "conclusion": "success"}]}]}
            self.assertTrue(GATE.already_deployed(self.revision))
            self.assertIn("/90/jobs?", get.call_args.args[0])
            get.return_value = {"jobs": [{"name": "release-gate", "status": "completed", "conclusion": "success"}]}
            self.assertFalse(GATE.already_deployed(self.revision))
            prior["display_title"] = f"Deploy production {'b' * 40}"
            get.reset_mock()
            self.assertFalse(GATE.already_deployed(self.revision))
            get.assert_not_called()

    def test_api_failure_emits_no_release_permission(self):
        import json
        with tempfile.TemporaryDirectory() as directory:
            event, output = Path(directory) / "event.json", Path(directory) / "output"
            event.write_text(json.dumps({"workflow_run": self.run_record(20)}), encoding="utf-8")
            with patch.dict(os.environ, {"GITHUB_EVENT_PATH": str(event), "GITHUB_OUTPUT": str(output),
                                         "GITHUB_REPOSITORY": self.repository}), \
                 patch.object(GATE, "workflow_runs", side_effect=RuntimeError("API unavailable")):
                with self.assertRaisesRegex(RuntimeError, "API unavailable"):
                    GATE.main()
            self.assertFalse(output.exists())

    def detail(self, trigger, runs, main_revision=None):
        return GATE.release_decision_detail(trigger, self.repository, main_revision or self.revision, runs)

    def test_a_still_running_workflow_waits_instead_of_skipping_the_release(self):
        # Regression: the test deployment finishes first, saw CI in progress,
        # and the rollout was skipped while the workflow reported success.
        trigger = self.run_record(10)
        running = self.run_record(20, status="in_progress", conclusion=None)
        state, reason = self.detail(trigger, {"ci.yml": [trigger], "deploy-test.yml": [running]})
        self.assertEqual(state, GATE.WAITING)
        self.assertIn("deploy-test.yml is still running", reason)
        self.assertFalse(self.decision(trigger, {"ci.yml": [trigger], "deploy-test.yml": [running]}))

        running.update(status="completed", conclusion="success")
        state, _ = self.detail(trigger, {"ci.yml": [trigger], "deploy-test.yml": [running]})
        self.assertEqual(state, GATE.READY)

    def test_queued_or_missing_workflow_is_waited_for_not_approved(self):
        trigger = self.run_record(10)
        queued = self.run_record(20, status="queued", conclusion=None)
        state, _ = self.detail(trigger, {"ci.yml": [trigger], "deploy-test.yml": [queued]})
        self.assertEqual(state, GATE.WAITING)
        state, reason = self.detail(trigger, {"ci.yml": [trigger]})
        self.assertEqual(state, GATE.WAITING)
        self.assertIn("not been dispatched", reason)

    def test_concluded_failure_blocks_instead_of_waiting(self):
        trigger = self.run_record(10)
        failed = self.run_record(20, conclusion="failure")
        state, reason = self.detail(trigger, {"ci.yml": [trigger], "deploy-test.yml": [failed]})
        self.assertEqual(state, GATE.BLOCKED)
        self.assertIn("did not succeed (failure)", reason)

    def gate_main(self, directory, trigger, **env):
        import json
        event, output = Path(directory) / "event.json", Path(directory) / "output"
        event.write_text(json.dumps({"workflow_run": trigger}), encoding="utf-8")
        environment = {"GITHUB_EVENT_PATH": str(event), "GITHUB_OUTPUT": str(output),
                       "GITHUB_REPOSITORY": self.repository, **env}
        return environment, output

    def test_gate_polls_until_the_slower_workflow_completes(self):
        trigger = self.run_record(10)
        running = self.run_record(20, status="in_progress", conclusion=None)
        done = self.run_record(20)
        calls = {"n": 0}

        def fake_runs(workflow, revision):
            calls["n"] += 1
            if workflow == "ci.yml":
                return [trigger]
            # The first full pass finds the test deployment still running; the
            # second pass (after the poll) finds it completed.
            return [running if calls["n"] <= 2 else done]

        with tempfile.TemporaryDirectory() as directory:
            environment, output = self.gate_main(
                directory, trigger,
                RELEASE_GATE_TIMEOUT_SECONDS="120", RELEASE_GATE_POLL_SECONDS="1")
            with patch.dict(os.environ, environment), \
                 patch.object(GATE, "workflow_runs", side_effect=fake_runs), \
                 patch.object(GATE, "github_get", return_value={"object": {"sha": self.revision}}), \
                 patch.object(GATE, "already_deployed", return_value=False), \
                 patch.object(GATE.time, "sleep") as sleep:
                GATE.main()
            self.assertIn("ready=true", output.read_text(encoding="utf-8"))
            sleep.assert_called_once()

    def test_gate_never_approves_after_the_timeout_expires(self):
        trigger = self.run_record(10)
        running = self.run_record(20, status="in_progress", conclusion=None)

        def fake_runs(workflow, revision):
            return [trigger] if workflow == "ci.yml" else [running]

        with tempfile.TemporaryDirectory() as directory:
            environment, output = self.gate_main(
                directory, trigger,
                RELEASE_GATE_TIMEOUT_SECONDS="0", RELEASE_GATE_POLL_SECONDS="1")
            with patch.dict(os.environ, environment), \
                 patch.object(GATE, "workflow_runs", side_effect=fake_runs), \
                 patch.object(GATE, "github_get", return_value={"object": {"sha": self.revision}}), \
                 patch.object(GATE, "already_deployed", return_value=False), \
                 patch.object(GATE.time, "sleep") as sleep:
                GATE.main()
            self.assertIn("ready=false", output.read_text(encoding="utf-8"))
            sleep.assert_not_called()

    def test_gate_stops_waiting_when_main_moves_on(self):
        # A newer push during the wait must never let the old revision deploy.
        trigger = self.run_record(10)
        running = self.run_record(20, status="in_progress", conclusion=None)

        def fake_runs(workflow, revision):
            return [trigger] if workflow == "ci.yml" else [running]

        with tempfile.TemporaryDirectory() as directory:
            environment, output = self.gate_main(
                directory, trigger,
                RELEASE_GATE_TIMEOUT_SECONDS="120", RELEASE_GATE_POLL_SECONDS="1")
            with patch.dict(os.environ, environment), \
                 patch.object(GATE, "workflow_runs", side_effect=fake_runs), \
                 patch.object(GATE, "github_get", return_value={"object": {"sha": "b" * 40}}), \
                 patch.object(GATE, "already_deployed", return_value=False), \
                 patch.object(GATE.time, "sleep") as sleep:
                GATE.main()
            self.assertIn("ready=false", output.read_text(encoding="utf-8"))
            sleep.assert_not_called()


if __name__ == "__main__":
    unittest.main()
