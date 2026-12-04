package server

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/ctyunrental"
	"github.com/openchat/openchat/server/store"
)

type ecsLifecycleStore struct {
	store.ECSRentalStore
	current  store.ECSRental
	next     time.Time
	receipts []store.ComputeTaskReceipt
}

func (s *ecsLifecycleStore) SaveECSRental(_ context.Context, r store.ECSRental, next time.Time, receipts []store.ComputeTaskReceipt) error {
	s.current, s.next = r, next
	s.receipts = append(s.receipts, receipts...)
	return nil
}

type ecsLifecycleCloud struct {
	ecsCloud
	resourceGone bool
	bill         ctyunrental.Bill
	releases     int
}

func (c *ecsLifecycleCloud) Gone(context.Context, *ctyunrental.Machine) (bool, error) {
	return c.resourceGone, nil
}

func (c *ecsLifecycleCloud) Release(context.Context, ctyunrental.Machine, string) error {
	c.releases++
	return nil
}

func (c *ecsLifecycleCloud) Bills(context.Context, ctyunrental.Machine, time.Time, time.Time, time.Time) (ctyunrental.Bill, error) {
	return c.bill, nil
}

func TestECSRentalWaitsForCompleteBillAndCapsCharge(t *testing.T) {
	now := time.Now().UTC()
	st := &ecsLifecycleStore{current: store.ECSRental{
		ID: "ecs_" + strings.Repeat("a", 32), UID: 38, NotifyBotUID: 982,
		State: store.ECSRentalProvisioning, MachineCount: 2, MaxUnits: 21_000_000, ConfirmedAt: now,
	}}
	cloud := &ecsLifecycleCloud{}
	h := &ECSRentalHandler{store: st, cloud: cloud}
	writeRentalTestDocument(t, st, ecsRentalDocument{AllowPartial: true, GraceSeconds: 30, Machines: []ecsRentalMachine{
		{Name: "cats-rent-test-1", State: "verified", Spec: ecsRentalMachineSpec{DurationSeconds: 60}, Ciphertext: "test-secret", MaxUnits: 12_000_000, Cloud: ctyunrental.Machine{ID: "vm", EIPID: "eip", Disks: []ctyunrental.Disk{{ID: "system"}}}},
		{Name: "cats-rent-test-2", State: "done", Billed: true, MaxUnits: 9_000_000},
	}})
	advance := func(at time.Time) ecsRentalDocument {
		t.Helper()
		if err := h.advanceRental(context.Background(), st.current, at, nil); err != nil {
			t.Fatal(err)
		}
		var updated ecsRentalDocument
		if err := json.Unmarshal(st.current.Document, &updated); err != nil {
			t.Fatal(err)
		}
		return updated
	}

	doc := advance(now)
	if st.current.State != store.ECSRentalActive || len(st.receipts) != 1 || !doc.Machines[0].Delivered || doc.Machines[1].Delivered {
		t.Fatal("expected only the verified machine to be delivered")
	}
	now = doc.Machines[0].DueAt
	doc.Machines[0].NextCheck = now.Add(time.Minute)
	writeRentalTestDocument(t, st, doc)
	advance(now)
	if len(st.receipts) != 2 || st.receipts[1].Status != "expiring" {
		t.Fatal("due time did not create an expiring receipt")
	}
	st.current.ReleaseMask = 1
	doc = advance(now.Add(time.Second))
	if cloud.releases != 1 || doc.Machines[0].Ciphertext != "" || st.current.State != store.ECSRentalReleasing {
		t.Fatal("single-machine release did not revoke credentials and request unsubscribe")
	}
	cloud.resourceGone = true
	advance(st.next)
	if st.current.State != store.ECSRentalAwaitingBill {
		t.Fatal("verified deletion should move to awaiting bill")
	}
	advance(st.next)
	if st.current.State != store.ECSRentalAwaitingBill || st.current.ChargedUnits != 0 || len(st.receipts) != 2 {
		t.Fatal("incomplete bill must leave the hold pending")
	}
	cloud.bill = ctyunrental.Bill{Complete: true, Units: 15_000_000}
	advance(st.next)
	if st.current.State != store.ECSRentalSettled || st.current.ChargedUnits != 12_000_000 || len(st.receipts) != 3 {
		t.Fatal("terminal settlement did not apply the delivered machine's approved cap")
	}
	ids := map[string]bool{}
	for _, receipt := range st.receipts {
		if ids[receipt.ReceiptID] || receipt.NotifyBotUID != 982 || strings.Contains(string(receipt.Payload), "test-secret") {
			t.Fatal("receipt is duplicated, misdirected or contains credentials")
		}
		ids[receipt.ReceiptID] = true
	}
}

func TestECSRentalFullOrderFailureDoesNotDeliverOrCharge(t *testing.T) {
	now := time.Now().UTC()
	st := &ecsLifecycleStore{current: store.ECSRental{
		ID: "ecs_" + strings.Repeat("b", 32), UID: 38, State: store.ECSRentalProvisioning,
		MachineCount: 2, MaxUnits: 20_000_000, ConfirmedAt: now,
	}}
	writeRentalTestDocument(t, st, ecsRentalDocument{Machines: []ecsRentalMachine{
		{State: "verified", Ciphertext: "test-secret", MaxUnits: 10_000_000, Cloud: ctyunrental.Machine{ID: "vm", EIPID: "eip", Disks: []ctyunrental.Disk{{ID: "system"}}}},
		{State: "done", Billed: true, MaxUnits: 10_000_000},
	}})
	h := &ECSRentalHandler{store: st, cloud: &ecsLifecycleCloud{resourceGone: true}}
	if err := h.advanceRental(context.Background(), st.current, now, nil); err != nil {
		t.Fatal(err)
	}
	if st.current.State != store.ECSRentalFailed || st.current.ChargedUnits != 0 || len(st.receipts) != 1 || st.receipts[0].Status != "failed" {
		t.Fatal("full order failure did not clean up with zero charge and one terminal receipt")
	}
	if strings.Contains(string(st.current.Document), "test-secret") {
		t.Fatal("recovered machine's credential was retained")
	}
}

func writeRentalTestDocument(t *testing.T, st *ecsLifecycleStore, doc ecsRentalDocument) {
	t.Helper()
	var err error
	st.current.Document, err = json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
}

func TestECSRentalMergesPartialAttachmentDiscovery(t *testing.T) {
	m := ecsRentalMachine{Name: "rental", Spec: ecsRentalMachineSpec{Spec: ctyunrental.Spec{SystemDiskType: "SAS", SystemDiskGB: 40, DataDisks: []ctyunrental.DiskSpec{{Type: "SSD", SizeGB: 20}}}}}
	first := ctyunrental.Machine{ID: "vm", Name: m.Name, ResourceID: "compute", IP: "192.0.2.1", EIPID: "eip", EIPResourceID: "network", Disks: []ctyunrental.Disk{{ID: "system", Packaged: true, System: true, Type: "SAS", SizeGB: 40}}}
	if !mergeRentalDiscovery(&m, first) || rentalAttachmentInventory(m) {
		t.Fatal("incomplete inventory was accepted or could not be recorded")
	}
	second := ctyunrental.Machine{ID: "vm", Name: m.Name, Disks: []ctyunrental.Disk{{ID: "data", ResourceID: "volume", Type: "SSD", SizeGB: 20}}}
	if !mergeRentalDiscovery(&m, second) || !rentalAttachmentInventory(m) || m.Cloud.IP != first.IP {
		t.Fatalf("partial discovery lost evidence: %+v", m.Cloud)
	}
	second.Disks[0].ResourceID = "another-volume"
	if mergeRentalDiscovery(&m, second) || m.Cloud.Disks[1].ResourceID != "volume" {
		t.Fatal("conflicting billing identity replaced an established attachment")
	}
}

func TestECSRentalAllAccountsRequiresAnAuthenticatedUID(t *testing.T) {
	public := &ECSRentalHandler{cfg: ecsRentalConfig{AllAccounts: true}}
	pilot := &ECSRentalHandler{cfg: ecsRentalConfig{Accounts: []int64{38}}}
	if !public.allowed(38) || !public.allowed(39) || public.allowed(0) || public.allowed(-1) {
		t.Fatal("all-account mode must allow authenticated users only")
	}
	if !pilot.allowed(38) || pilot.allowed(39) || (&ECSRentalHandler{}).allowed(38) || (*ECSRentalHandler)(nil).allowed(38) {
		t.Fatal("allowlist and disabled deployments must retain their existing behavior")
	}
}
