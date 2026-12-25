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
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openchat/openchat/server/store"
)

// Collection includes hashing on the host, SSH, storage and read-back verification.
// Its business deadline is independent of the short, renewable worker claim.
const jobClaimLease = time.Minute
const jobHeartbeat = 15 * time.Second
const jobLeaseIOTimeout = 10 * time.Second
const jobCollectionTimeout = 45 * time.Minute
const jobManifestTimeout = 10 * time.Minute

var errJobOutputLimit = errors.New("job output limit exceeded")

// Job leases are independent of rental leases: a file transfer never delays billing or reclamation.
func (h *ECSRentalHandler) runJobWorker(ctx context.Context, s store.ECSJobStore) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	// Keep one collection slot per worker, but never let long transfers
	// occupy all the polling loops: probes also deliver rental changes.
	collection := make(chan struct{}, 1)
	var pending sync.WaitGroup
	defer pending.Wait()
	for ctx.Err() == nil {
		claim, cancel := context.WithTimeout(ctx, jobLeaseIOTimeout)
		j, err := s.ClaimECSJob(claim, jobClaimLease)
		cancel()
		if err == nil && j != nil {
			var phase struct{ State string }
			if json.Unmarshal(j.Document, &phase) == nil && phase.State == "collecting" {
				select {
				case collection <- struct{}{}:
					pending.Go(func() {
						defer func() { <-collection }()
						if err := h.stepJob(ctx, s, *j, time.Now().UTC()); err != nil && ctx.Err() == nil {
							log.Print("ECS job checkpoint unavailable")
						}
					})
				default:
					// Release the live claim without spending a collection attempt.
					j.NextAt = time.Now().UTC().Add(3 * time.Second)
					save, finish := context.WithTimeout(ctx, jobLeaseIOTimeout)
					err = s.SaveECSJob(save, *j, nil)
					finish()
				}
			} else {
				err = h.stepJob(ctx, s, *j, time.Now().UTC())
			}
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

type jobTarget struct {
	host, password, fingerprint string
	internalZOS                 bool
	termRevision                int64
}

type jobFileStream func(context.Context, jobTarget, string, io.Writer) error

func (h *ECSRentalHandler) stepJob(ctx context.Context, s store.ECSJobStore, j store.ECSJob, now time.Time) error {
	work, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	stop, done := make(chan struct{}), make(chan struct{})
	// Use a copy: the checkpoint changes Document and NextAt during the step.
	go func(claim store.ECSJob) {
		defer close(done)
		ticker := time.NewTicker(jobHeartbeat)
		defer ticker.Stop()
		for {
			select {
			case <-work.Done():
				return
			case <-stop:
				return
			case <-ticker.C:
				renew, finish := context.WithTimeout(work, jobLeaseIOTimeout)
				err := s.RenewECSJob(renew, claim, jobClaimLease)
				finish()
				if err != nil {
					cancel(err)
					return
				}
			}
		}
	}(j)
	receipts, err := h.prepareJobStep(work, s, &j, now)
	// Join any in-flight renewal before deciding whether to publish receipts.
	close(stop)
	<-done
	if cause := context.Cause(work); cause != nil {
		return cause
	}
	if err != nil {
		return err
	}
	save, finish := context.WithTimeout(work, jobLeaseIOTimeout)
	defer finish()
	return s.SaveECSJob(save, j, receipts)
}

func (h *ECSRentalHandler) prepareJobStep(ctx context.Context, s store.ECSJobStore, j *store.ECSJob, now time.Time) ([]store.ComputeTaskReceipt, error) {
	var d ecsJobDoc
	if err := json.Unmarshal(j.Document, &d); err != nil {
		return nil, err
	}
	r, err := h.store.GetECSRental(ctx, j.UID, j.RentalID)
	if err != nil {
		return nil, err
	}
	var doc ecsRentalDocument
	if r == nil || json.Unmarshal(r.Document, &doc) != nil {
		return nil, errors.New("missing job rental")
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
		// Losing the machine between collection attempts must not erase
		// automatic output that the previous manifest could not verify.
		if d.State == "collecting" && d.pendingResults().OutputDir {
			d.Pending.OutputDir = true
		}
		d.State, d.Problem = "failed", "resource_unavailable"
	} else {
		budget := 150 * time.Second
		if d.State == "collecting" {
			budget = jobCollectionTimeout
		}
		step, cancel := context.WithDeadline(ctx, minJobDeadline(now.Add(budget), m.HardDeadline))
		defer cancel()
		if d.State == "queued" {
			// Persist probe-only recovery before SSH. Even losing the remote
			// claim directory after an uncertain launch must not replay a command.
			start, finish := context.WithTimeout(step, jobLeaseIOTimeout)
			err = s.StartECSJob(start, *j)
			finish()
			if err != nil {
				return nil, err
			}
		}
		target := jobTarget{host: host, password: secret.Password, fingerprint: m.HostKey,
			internalZOS: h.internalZOS(m), termRevision: m.TermRevision}
		err = h.advanceJob(step, &d, target, j.UID, time.Now().UTC(), m.DueAt)
		if err != nil {
			d.Failures++
			d.Problem = "remote_unavailable"
			if d.State == "collecting" {
				d.Problem = "artifacts_incomplete"
				if errors.Is(err, errJobOutputLimit) {
					d.Problem = "artifacts_limit"
				}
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
		if d.Failures > 0 {
			// Don't exhaust every attempt during the same short outage.
			retry := time.Now().UTC().Add(time.Duration(d.Failures) * 10 * time.Second)
			j.NextAt = minJobDeadline(retry, m.HardDeadline)
		}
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
	return receipts, err
}

func minJobDeadline(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

func jobManifestID(f jobRemoteFile) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(f.Path+"\x00"+f.SHA256)))
}

// Register the entire manifest before the first transfer can fail. A new
// scan may omit files or return different contents for the same path.
func (d *ecsJobDoc) trackManifest(files []jobRemoteFile, seen map[string]bool) {
	if d.Unsaved == nil {
		d.Unsaved = make(map[string]string)
	}
	for _, f := range files {
		id := jobManifestID(f)
		if seen[id] {
			continue
		}
		p := f.Path
		if !slices.Contains(d.Args.Files, p) && !slices.ContainsFunc(d.Args.Dirs, func(dir string) bool { return strings.HasPrefix(p, dir+"/") }) {
			// The manifest always includes the automatic directory. Once
			// a new output is identified its ID guards the retry instead.
			p = ""
			d.Pending.OutputDir = false
		}
		if _, known := d.Unsaved[id]; !known {
			d.Unsaved[id] = p
		}
	}
}

func (h *ECSRentalHandler) advanceJob(ctx context.Context, d *ecsJobDoc, t jobTarget, uid int64, now, due time.Time) error {
	run := func(script string) (string, error) {
		if err := ctx.Err(); err != nil {
			return "", err
		}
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
		if err != nil || res.Truncated {
			return "", errors.New("remote command unavailable")
		}
		if res.ExitCode != 0 {
			if strings.Contains(res.Stderr, "job output limit exceeded") || strings.Contains(res.Stderr, "job manifest limit exceeded") {
				return "", errJobOutputLimit
			}
			return "", errors.New("remote command unavailable")
		}
		return res.Stdout, nil
	}
	if d.State == "collecting" && (d.Problem == "artifacts_incomplete" || d.Problem == "artifacts_limit") && len(d.Unsaved) == 0 && len(d.Args.Files)+len(d.Args.Dirs) == 0 {
		d.Pending.OutputDir = true
	}
	d.Problem = ""
	if d.State == "queued" {
		// Only the rental budget is renewable. Keep the user's original
		// timeout even when the initial rental would end sooner.
		budget := due.Add(-30 * time.Second).Sub(now)
		if budget < time.Second {
			d.State, d.Problem = "failed", "insufficient_time"
			return nil
		}
		command, err := h.codec.decrypt(uid, d.Command)
		if err != nil {
			d.State, d.Problem = "failed", "command_unavailable"
			return nil
		}
		// The launch script uses an atomic directory keyed by the persisted job key.
		// After uncertain acceptance only probe; never run the user's command twice.
		d.State = "starting"
		_, err = run(jobLaunchTermScript(d.Key, string(command), budget, d.Timeout, t.termRevision, due))
		d.Command = ""
		return err
	}
	if d.State != "collecting" {
		raw, err := run(jobTermProbeScript(d.Key, t.termRevision, due))
		if err != nil {
			return err
		}
		state, code, out, stderr, err := parseJobProbe(raw)
		if err != nil {
			return err
		}
		if state == "lost" || (state == "missing" && d.State == "running") {
			d.State, d.Problem = "failed", "process_lost"
			return nil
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
	d.trackManifest(files, seen)
	for _, f := range files {
		id := jobManifestID(f)
		if seen[id] {
			continue
		}
		if len(d.Artifacts) >= jobRemoteCountMax || f.Size < 0 || f.Size > jobRemoteFileMax || used+f.Size > jobRemoteTotalMax {
			return errors.New("output quota exceeded")
		}
		if err = h.saveJobFile(ctx, t, f, jobObjectKey(*d, id)); err != nil {
			h.metrics.record("archive_error", 0)
			return err
		}
		h.metrics.record("archive_saved", f.Size)
		d.Artifacts = append(d.Artifacts, jobArtifact{ID: id, Size: f.Size, SHA: f.SHA256, Path: f.Path})
		seen[id] = true
		delete(d.Unsaved, id)
		used += f.Size
	}
	switch {
	case !d.pendingResults().Empty():
		d.State, d.Problem = "failed", "results_pending"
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
		return zos.transferJobObject(ctx, t, f, key, runJobTransferSSH)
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
