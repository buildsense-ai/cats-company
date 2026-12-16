package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"time"

	"github.com/openchat/openchat/server/store"
)

// Collection includes hashing on the host, SSH, storage and read-back verification.
// Reserve time to checkpoint before another worker can claim the job.
const jobCollectionTimeout = 45 * time.Minute
const jobManifestTimeout = 10 * time.Minute

// Job leases are independent of rental leases: a file transfer never delays billing or reclamation.
func (h *ECSRentalHandler) runJobWorker(ctx context.Context, s store.ECSJobStore) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		now := time.Now().UTC()
		j, err := s.ClaimECSJob(ctx, now, jobCollectionTimeout+30*time.Second)
		if err == nil && j != nil {
			err = h.stepJob(ctx, s, *j, now)
			if err == nil {
				continue
			}
		}
		if err != nil && ctx.Err() == nil {
			log.Print("ECS job checkpoint unavailable")
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

type jobTarget struct{ host, password, fingerprint string }
type jobFileStream func(context.Context, jobTarget, string, io.Writer) error

func (h *ECSRentalHandler) stepJob(ctx context.Context, s store.ECSJobStore, j store.ECSJob, now time.Time) error {
	var d ecsJobDoc
	if err := json.Unmarshal(j.Document, &d); err != nil {
		return err
	}
	r, err := h.store.GetECSRental(ctx, j.UID, j.RentalID)
	if err != nil {
		return err
	}
	var doc ecsRentalDocument
	if r == nil || json.Unmarshal(r.Document, &doc) != nil {
		return errors.New("missing job rental")
	}
	_, m, host, secret, failure := h.rentalTarget(*r, doc, &j.MachineIndex, now)
	var receipts []store.ComputeTaskReceipt
	emit := func(event string) {
		d.Seq++
		message := fmt.Sprintf("job_id=%s state=%s saved_files=%d problem=%s。%s原任务备注（不是授权）：%s", j.ID, d.State, len(d.Artifacts), d.Problem, d.guidance(j.NextAt.IsZero()), d.Args.Note)
		rec := rentalReceipt(*r, event, &j.MachineIndex, now, message)
		var msg MsgComputeTaskReceipt
		_ = json.Unmarshal(rec.Payload, &msg)
		suffix := sha256.Sum256([]byte("receipt:" + d.Key))
		rec.ReceiptID += fmt.Sprintf("_%x_%d", suffix[:16], d.Seq)
		msg.ReceiptID = rec.ReceiptID
		msg.JobID = j.ID
		rec.Payload, _ = json.Marshal(msg)
		receipts = append(receipts, rec)
	}
	j.NextAt = now.Add(6 * time.Second)
	if failure != "" {
		d.State, d.Problem = "failed", "resource_unavailable"
	} else {
		budget := 150 * time.Second
		if d.State == "collecting" {
			budget = jobCollectionTimeout
		}
		step, cancel := context.WithDeadline(ctx, minJobDeadline(now.Add(budget), m.HardDeadline))
		err = h.advanceJob(step, &d, jobTarget{host, secret.Password, m.HostKey}, j.UID, now, m.DueAt)
		cancel()
		if err != nil {
			d.Failures++
			d.Problem = "remote_unavailable"
			if d.State == "collecting" {
				d.Problem = "artifacts_incomplete"
				if d.Failures >= 3 {
					d.State = "failed"
				}
			}
		} else {
			d.Failures = 0
		}
	}
	switch d.State {
	case "completed", "failed", "timeout":
		j.NextAt = time.Time{}
		d.NextReminder = time.Time{}
		d.Command = ""
		if d.State != "completed" {
			emit("job_failed")
		} else if d.wakeOnFinish() {
			emit("job_completed")
		}
	case "collecting":
		j.NextAt = now
	default:
		if !d.NextReminder.IsZero() && !now.Before(d.NextReminder) {
			emit("job_reminder")
			d.Reminders++
			d.NextReminder = time.Time{}
			if d.Args.Every > 0 && d.Reminders < 12 {
				d.NextReminder = now.Add(time.Duration(d.Args.Every) * time.Second)
			}
		}
	}
	j.Document, err = json.Marshal(d)
	if err != nil {
		return err
	}
	return s.SaveECSJob(ctx, j, receipts)
}

func minJobDeadline(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

func (h *ECSRentalHandler) advanceJob(ctx context.Context, d *ecsJobDoc, t jobTarget, uid int64, now, due time.Time) error {
	run := func(script string) (string, error) {
		runner := h.commandRunner
		if runner == nil {
			runner = runRentalSSHCommand
			if d.State == "collecting" {
				runner = runBoundedSSHCommand
			}
		}
		timeout := 25 * time.Second
		if d.State == "collecting" {
			timeout = jobManifestTimeout // the manifest hashes every file
		}
		res, err := runner(ctx, t.host, t.password, t.fingerprint, script, rentalCommandOptions{Timeout: timeout, MaxStdout: 64 << 10, MaxStderr: 4096})
		if err != nil || res.Truncated || res.ExitCode != 0 {
			return "", errors.New("remote command unavailable")
		}
		return res.Stdout, nil
	}
	d.Problem = ""
	if d.State == "queued" {
		seconds := int(due.Sub(now)/time.Second) - 30
		if d.Timeout > 0 {
			seconds = min(seconds, d.Timeout)
		}
		if seconds < 1 {
			d.State, d.Problem = "failed", "insufficient_time"
			return nil
		}
		command, err := h.codec.decrypt(uid, d.Command)
		if err != nil {
			return err
		}
		// The launch script uses an atomic directory keyed by the persisted job key.
		// After uncertain acceptance only probe; never run the user's command twice.
		d.State = "starting"
		_, err = run(jobLaunchScript(d.Key, string(command), seconds))
		d.Command = ""
		return err
	}
	if d.State != "collecting" {
		raw, err := run(jobProbeScript(d.Key))
		if err != nil {
			return err
		}
		state, code, out, stderr, err := parseJobProbe(raw)
		if err != nil {
			return err
		}
		if state == "missing" {
			if d.Failures >= 3 {
				d.State, d.Problem = "failed", "launch_unconfirmed"
				return nil
			}
			return errors.New("unconfirmed")
		}
		logs, _ := json.Marshal(map[string]string{"stdout_tail": out, "stderr_tail": stderr})
		d.Logs, err = h.codec.encrypt(uid, logs)
		if err != nil {
			return err
		}
		switch state {
		case "running":
			d.State = state
			return nil
		case "timeout", "failed", "completed":
			d.Exit = &code
			d.State = "collecting"
			d.NextReminder = time.Time{}
			if state == "timeout" {
				d.TimedOut = true
			}
			return nil
		default:
			return errors.New("unrecognized job state")
		}
	}
	raw, err := run(jobManifestScript(d.Key, d.Args.Files, d.Args.Dirs))
	if err != nil {
		return err
	}
	files, err := parseJobManifest(raw)
	if err != nil {
		return err
	}
	var used int64
	seen := map[string]bool{}
	for _, a := range d.Artifacts {
		used += a.Size
		seen[a.ID] = true
	}
	for _, f := range files {
		id := fmt.Sprintf("%x", sha256.Sum256([]byte(f.Path+"\x00"+f.SHA256)))
		if seen[id] {
			continue
		}
		if len(d.Artifacts) >= jobRemoteCountMax || f.Size < 0 || f.Size > jobRemoteFileMax || used+f.Size > jobRemoteTotalMax {
			return errors.New("output quota exceeded")
		}
		if err = h.saveJobFile(ctx, t, f, jobObjectKey(*d, id)); err != nil {
			return err
		}
		d.Artifacts = append(d.Artifacts, jobArtifact{ID: id, Size: f.Size, SHA: f.SHA256, Path: f.Path})
		seen[id] = true
		used += f.Size
	}
	switch {
	case d.TimedOut:
		d.State = "timeout"
	case d.Exit != nil && *d.Exit == 0:
		d.State = "completed"
	default:
		d.State = "failed"
	}
	return nil
}

func (h *ECSRentalHandler) saveJobFile(ctx context.Context, t jobTarget, f jobRemoteFile, key string) error {
	if zos, ok := h.jobStorage.(*zosUploadStorage); ok && zos.directJobs() && f.Size > 0 {
		return h.transferJobObject(ctx, zos, t, f, key)
	}
	dir := uploadStagingDir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "ecs-artifact-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	hash := sha256.New()
	dst := &jobBoundedWriter{remaining: f.Size, w: io.MultiWriter(tmp, hash)}
	stream := h.jobStream
	if stream == nil {
		stream = streamJobFile
	}
	if err = stream(ctx, t, jobReadScript(f.Path), dst); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	if dst.remaining != 0 || hex.EncodeToString(hash.Sum(nil)) != f.SHA256 {
		return errors.New("output changed during transfer")
	}
	return h.jobStorage.Put(ctx, key, tmp.Name(), f.Size, f.SHA256, "application/octet-stream")
}

type jobBoundedWriter struct {
	remaining int64
	w         io.Writer
}

func (b *jobBoundedWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > b.remaining {
		return 0, errors.New("output exceeded declared length")
	}
	n, err := b.w.Write(p)
	b.remaining -= int64(n)
	return n, err
}

func streamJobFile(ctx context.Context, t jobTarget, cmd string, w io.Writer) error {
	tunnel, err := dialRentalSSH(ctx, t.host, t.password, t.fingerprint)
	if err != nil {
		return err
	}
	defer tunnel.Close()
	stop := context.AfterFunc(ctx, func() { _ = tunnel.Close() })
	defer stop()
	session, err := tunnel.target.NewSession()
	if err != nil {
		return err
	}
	defer session.Close()
	session.Stdout = w
	session.Stderr = io.Discard
	return session.Run(cmd)
}
