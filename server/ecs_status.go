package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/openchat/openchat/server/store"
)

// HandleECSStatus is a read-only owner endpoint. Only look up the jobs named
// by the cards; never run the tool, contact the cloud or open a credential.
func (h *ECSRentalHandler) HandleECSStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int) { writeJSON(w, code, map[string]string{"error": http.StatusText(code)}) }
	if r.Method != http.MethodGet {
		fail(http.StatusMethodNotAllowed)
		return
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		fail(http.StatusUnauthorized)
		return
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	id, ids := q.Get("quote_id"), q["job_id"]
	if err != nil || len(q["quote_id"]) != 1 || !ecsRentalID.MatchString(id) || len(ids) > 8 || len(q) != 1+min(1, len(ids)) {
		fail(http.StatusBadRequest)
		return
	}
	seen := make(map[string]bool)
	for _, job := range ids {
		if !ecsJobID.MatchString(job) || seen[job] {
			fail(http.StatusBadRequest)
			return
		}
		seen[job] = true
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	rental, err := h.store.GetECSRental(ctx, uid, id)
	if errors.Is(err, store.ErrComputeTaskNotFound) || err == nil && (rental == nil || rental.UID != uid || rental.ID != id) {
		fail(http.StatusNotFound)
		return
	}
	var doc ecsRentalDocument
	db, ok := h.store.(store.ECSJobStore)
	if err != nil || (!ok && len(ids) > 0) || json.Unmarshal(rental.Document, &doc) != nil || len(doc.Machines) == 0 || len(doc.Machines) > store.ECSRentalMaxMachines {
		fail(http.StatusServiceUnavailable)
		return
	}
	h.refreshTrafficConfig(doc)
	out := ecsCardRental(*rental, doc)
	jobs := make([]map[string]any, 0, len(ids))
	for _, job := range ids {
		j, err := db.GetECSJob(ctx, uid, id, job)
		if errors.Is(err, store.ErrComputeTaskNotFound) {
			continue // A missing job must not hide the lease or other jobs.
		}
		var d ecsJobDoc
		if err != nil || j == nil || j.UID != uid || j.RentalID != id || j.ID != job || json.Unmarshal(j.Document, &d) != nil {
			fail(http.StatusServiceUnavailable)
			return
		}
		jobs = append(jobs, ecsCardJob(*j, d))
	}
	out["jobs"] = jobs
	writeJSON(w, http.StatusOK, out)
}

// Use the tool's existing cost and deadline calculations, but explicitly
// select card fields. Do not forward provider metadata or diagnostics.
func ecsCardRental(r store.ECSRental, doc ecsRentalDocument) map[string]any {
	pick := func(src map[string]any, keys ...string) map[string]any {
		dst := make(map[string]any)
		for _, key := range keys {
			if v, ok := src[key]; ok {
				dst[key] = v
			}
		}
		return dst
	}
	view := rentalView(r, doc, time.Now())
	out := pick(view, "mode", "quote_id", "state", "quote_expired", "quote_expires_at", "max_units", "units_per_credit", "reserve_breakdown", "estimated_units", "charged_units", "released_units")
	machines := view["machines"].([]map[string]any)
	for i, machine := range machines {
		v := pick(machine, "state", "ready_at", "due_at", "remind_at", "term_revision", "release_requested", "hardware", "egress_billing", "egress_metering", "hourly_units", "max_units", "charged_units", "estimated_units", "estimated_compute_units")
		s := doc.Machines[i].Spec
		v["spec"] = map[string]any{"provider": s.Provider, "purchase_mode": s.PurchaseMode, "duration_seconds": s.DurationSeconds, "disk_gib": s.SystemDiskGB, "bandwidth_mbps": s.BandwidthMbps, "egress_budget_gb": s.EgressBudgetGB}
		v["problem"] = doc.Machines[i].Problem != ""
		machines[i] = v
	}
	out["machines"] = machines
	return out
}

func ecsCardJob(j store.ECSJob, d ecsJobDoc) map[string]any {
	terminal := j.NextAt.IsZero()
	out := map[string]any{"job_id": j.ID, "machine_index": j.MachineIndex, "state": d.State, "terminal": terminal, "collections": d.Collections, "artifact_count": len(d.Artifacts)}
	if terminal {
		out["exit_code"], out["discard_confirmed"] = d.Exit, !d.DiscardedAt.IsZero()
		if p := d.pendingResults(); !p.Empty() {
			out["pending_counts"] = map[string]any{"files": len(p.Files), "dirs": len(p.Dirs), "output": p.OutputDir}
			if d.State == "completed" {
				out["state"], d.Problem = "failed", "results_pending"
			}
		}
	}
	switch d.Problem {
	case "process_lost", "artifacts_incomplete", "artifacts_limit", "remote_unavailable", "launch_unconfirmed", "resource_unavailable", "insufficient_time", "command_unavailable", "results_pending":
		out["problem"] = d.Problem
	case "":
	default:
		out["problem"] = "unknown"
	}
	return out
}
