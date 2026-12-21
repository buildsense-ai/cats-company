package server

import (
	"errors"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type sharedGuardDB struct {
	*deploymentTestStore
	term                *types.CloudWorkerPackageTerm
	lookupErr, auditErr error
}

func (s *sharedGuardDB) GetSharedCloudWorkerPackageTerm(int64) (*types.CloudWorkerPackageTerm, error) {
	return s.term, s.lookupErr
}

func (s *sharedGuardDB) CheckSharedWorkerRenewal(CloudWorkerLifecycle) error { return s.auditErr }

func TestSharedGuardRenewalAndExpiry(t *testing.T) {
	h, base := newSharedTermHandler(t)
	db := &sharedGuardDB{deploymentTestStore: h.db.(*deploymentTestStore)}
	h.db = db
	now := time.Now().UTC()
	later := now.Add(time.Hour)
	row := base.row
	row.PackageExpiresAt = now.Add(-24 * time.Hour)
	row.DeleteAfter = now
	for _, mode := range []string{"legacy", "", "follow_plan"} {
		row.ExpiryMode = mode
		for _, state := range []string{"active", "delete_pending", "delete_failed"} {
			row.State = state
			check := func(status string, hold bool) {
				t.Helper()
				out := h.unchangedSharedRenewal(row.OwnerUID, row)
				if out.Status != status || out.ExpiresAt == nil || !out.ExpiresAt.Equal(row.PackageExpiresAt) || h.holdSharedWorkerExpiry(row, now) != hold {
					t.Fatalf("%s/%s want %s hold=%t: %+v", mode, state, status, hold, out)
				}
			}
			db.term = &types.CloudWorkerPackageTerm{ExpiresAt: &later}
			check("failed", true)
			db.term.ExpiresAt = nil
			check("failed", true)
			db.term.ExpiresAt = &row.PackageExpiresAt
			check("unchanged", false)
			db.term = nil
			check("not_covered", false)
			db.auditErr = errors.New("failed renewal")
			check("not_covered", true)
			db.auditErr = nil
			db.lookupErr = errors.New("unavailable")
			check("failed", true)
			db.lookupErr = nil
		}
	}
	row.ExpiryMode = "fixed"
	db.term = &types.CloudWorkerPackageTerm{}
	if h.holdSharedWorkerExpiry(row, now) {
		t.Fatal("fixed term inherited package")
	}
	row.ExpiryMode = "permanent"
	if !h.holdSharedWorkerExpiry(row, now) {
		t.Fatal("permanent worker expired")
	}
	row.ExpiryMode = "legacy"
	row.RetainData = true
	if h.holdSharedWorkerExpiry(row, now) {
		t.Fatal("explicit deletion blocked")
	}
	row.State = "active"
	row.DeleteAfter = time.Time{}
	if !h.holdSharedWorkerExpiry(row, now) {
		t.Fatal("retained worker paused despite longer entitlement")
	}
}

func TestSharedGuardAuditStatuses(t *testing.T) {
	store := &autoRenewHandlerStore{commercialTestStore: newCommercialTestStore()}
	h := NewAccountAdminHandler(accountTestUserLookup{}, nil, nil, store)
	for i, status := range []string{"unchanged", "not_covered", "failed", "applied", "unknown"} {
		h.recordCloudWorkerRenewRuns(7, "renew", &types.CloudWorkerRenewReport{Outcomes: []types.CloudWorkerRenewOutcome{{TenantName: "worker", Status: status}}})
		if status == "unknown" {
			status = "failed"
		}
		if len(store.runs) != i+1 || store.runs[i].Status != status {
			t.Fatalf("audit: %+v", store.runs)
		}
	}
}
