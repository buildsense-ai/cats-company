package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/ctyunrental"
	"github.com/openchat/openchat/server/store"
)

type ecsCatalogTestCloud struct {
	ecsCloud
	catalog ctyunrental.Catalog
}

func (c ecsCatalogTestCloud) Catalog(context.Context) (ctyunrental.Catalog, error) {
	return c.catalog, nil
}

func TestECSRentalCatalogReturnsPublicSelectionOptions(t *testing.T) {
	cloud := ecsCatalogTestCloud{catalog: ctyunrental.Catalog{
		RegionID: "internal-region", AZName: "internal-zone",
		Flavors:      []ctyunrental.Flavor{{Name: "s7.large.2", VCPU: 2, RAMGB: 4}},
		Images:       []ctyunrental.Image{{ID: "public-image", Name: "Ubuntu 22.04"}},
		SystemDisks:  []ctyunrental.DiskLimit{{Type: "SAS", MinGB: 40, MaxGB: 100}},
		DataDisks:    []ctyunrental.DiskLimit{{Type: "SSD", MinGB: 40, MaxGB: 100}},
		MaxDataDisks: 1, RefreshedAt: time.Now().UTC(),
	}}
	handler := ECSRentalHandler{cloud: cloud, cfg: ecsRentalConfig{AllAccounts: true, MaxMachines: 32}}
	result, data, err := handler.call(context.Background(), 7, 0, ecsRentalArgs{Action: "catalog"})
	if err != nil || result == nil || result.IsError {
		t.Fatalf("catalog result = %+v, err=%v", result, err)
	}
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, field := range []string{`"flavors"`, `"images"`, `"system_disks"`, `"data_disks"`, `"max_data_disks":1`, `"refreshed_at"`, `"max_machines":32`, "s7.large.2", "public-image"} {
		if !strings.Contains(text, field) {
			t.Errorf("catalog missing %s: %s", field, text)
		}
	}
	if strings.Contains(text, "internal-") || strings.Contains(text, `"region_id"`) || strings.Contains(text, `"az_name"`) {
		t.Fatalf("catalog exposed cloud location: %s", text)
	}
}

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
	resourceGone  bool
	bill          ctyunrental.Bill
	releases      int
	traffic       ctyunrental.TrafficUsage
	trafficErr    error
	trafficCalls  int
	trafficExpiry time.Time
	trafficFrom   time.Time
}

func (c *ecsLifecycleCloud) Gone(context.Context, *ctyunrental.Machine) (bool, error) {
	return c.resourceGone, nil
}

func (c *ecsLifecycleCloud) Release(context.Context, ctyunrental.Machine, string) error {
	c.releases++
	return nil
}

func (c *ecsLifecycleCloud) Traffic(ctx context.Context, _ ctyunrental.Machine, from, _ time.Time) (ctyunrental.TrafficUsage, error) {
	c.trafficFrom = from
	c.trafficCalls++
	c.trafficExpiry, _ = ctx.Deadline()
	return c.traffic, c.trafficErr
}

func (c *ecsLifecycleCloud) Bills(context.Context, ctyunrental.Machine, time.Time, time.Time, time.Time, time.Time) (ctyunrental.Bill, error) {
	return c.bill, nil
}

type ecsRejectingCreateStore struct {
	ecsLifecycleStore
	intent ecsRentalMachine
}

func (s *ecsRejectingCreateStore) SaveECSRentalCreateIntent(_ context.Context, _ store.ECSRental, _ int, machine json.RawMessage) error {
	return json.Unmarshal(machine, &s.intent)
}

type ecsRejectingCreateCloud struct {
	ecsCloud
	onCreate func()
}

func (c *ecsRejectingCreateCloud) Create(context.Context, ctyunrental.Spec, string, string, string, string) (ctyunrental.Order, error) {
	c.onCreate()
	return ctyunrental.Order{}, ctyunrental.ErrRejected
}

func (c *ecsRejectingCreateCloud) Find(context.Context, string) (ctyunrental.Machine, error) {
	return ctyunrental.Machine{}, ctyunrental.ErrNotFound
}

func TestECSRentalCreateRejectionRefundsOnlyKnownFirstRequest(t *testing.T) {
	t.Setenv(botModelEncryptionKeyEnv, strings.Repeat("ab", 32))
	codec, err := newBotModelSecretCodecFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	for _, phase := range []string{"prepared", "creating"} {
		t.Run(phase, func(t *testing.T) {
			now := time.Now().UTC()
			st := &ecsRejectingCreateStore{ecsLifecycleStore: ecsLifecycleStore{current: store.ECSRental{
				ID: "ecs_test", UID: 38, State: store.ECSRentalProvisioning, ConfirmedAt: now, MachineCount: 1,
			}}}
			calls := 0
			cloud := &ecsRejectingCreateCloud{onCreate: func() {
				calls++
				if phase == "prepared" && (st.intent.State != "creating" || !st.intent.CreateUncertain || !st.intent.StartedAt.Equal(now)) {
					t.Fatal("first provider call ran before the create intent was persisted")
				}
			}}
			h := &ECSRentalHandler{store: st, cloud: cloud, codec: codec}
			m := ecsRentalMachine{Name: "test-machine", State: phase, StartedAt: now}
			if err := h.prepareMachine(st.current.UID, &m); err != nil {
				t.Fatal(err)
			}
			writeRentalTestDocument(t, &st.ecsLifecycleStore, ecsRentalDocument{Machines: []ecsRentalMachine{m}})
			if err := h.advanceRental(t.Context(), st.current, now, nil); err != nil {
				t.Fatal(err)
			}
			want := store.ECSRentalFailed
			if phase == "creating" {
				want = store.ECSRentalReleasing
			}
			if calls != 1 || st.current.State != want || st.current.ChargedUnits != 0 {
				t.Fatalf("create rejection = state %s, amount %d, calls %d; want %s", st.current.State, st.current.ChargedUnits, calls, want)
			}
		})
	}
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
		{Name: "cats-rent-test-1", State: "verified", Spec: ecsRentalMachineSpec{DurationSeconds: 60}, Ciphertext: "test-secret", MaxUnits: 12_000_000, Price: ctyunrental.Price{HourlyUnits: 40_000_000, TrafficUnitsPerGB: 1}, Cloud: ctyunrental.Machine{ID: "vm", EIPID: "eip", Disks: []ctyunrental.Disk{{ID: "system"}}}},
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
	cloud.traffic = ctyunrental.TrafficUsage{Bytes: 69_171_842, Through: now.Truncate(time.Minute)}
	st.current.ReleaseMask = 1
	doc = advance(now.Add(time.Second))
	if cloud.releases != 0 || cloud.trafficCalls != 1 || doc.Machines[0].Ciphertext != "" || st.current.State != store.ECSRentalReleasing {
		t.Fatal("release must revoke credentials and save the final observation before unsubscribing")
	}
	if m := doc.Machines[0]; !m.ReleaseTrafficChecked || !m.TrafficVerified || !cloud.trafficFrom.Equal(m.ReadyAt) || m.LastTrafficBytes != cloud.traffic.Bytes || !m.TrafficThrough.Equal(cloud.traffic.Through) {
		t.Fatalf("final traffic was not persisted: %+v", m)
	}
	advance(st.next)
	if cloud.releases != 1 || cloud.trafficCalls != 1 {
		t.Fatal("release must proceed without querying traffic again")
	}
	cloud.resourceGone = true
	advance(st.next)
	if st.current.State != store.ECSRentalAwaitingBill {
		t.Fatal("verified deletion should move to awaiting bill")
	}
	advance(st.next)
	if st.current.State != store.ECSRentalSettled || st.current.ChargedUnits <= 0 || st.current.ChargedUnits > 12_000_000 || len(st.receipts) != 3 {
		t.Fatalf("unpublished bill did not settle from the quote: %s charged=%d", st.current.State, st.current.ChargedUnits)
	}
	ids := map[string]bool{}
	for _, receipt := range st.receipts {
		if ids[receipt.ReceiptID] || receipt.NotifyBotUID != 982 || strings.Contains(string(receipt.Payload), "test-secret") {
			t.Fatal("receipt is duplicated, misdirected or contains credentials")
		}
		ids[receipt.ReceiptID] = true
	}
}

func TestECSRentalReleaseProceedsWhenTrafficQueryTimesOut(t *testing.T) {
	now := time.Now().UTC()
	sampleTime := now.Truncate(time.Minute).Add(-time.Minute)
	cloud := &ecsLifecycleCloud{trafficErr: context.DeadlineExceeded}
	h := &ECSRentalHandler{cloud: cloud}
	m := ecsRentalMachine{
		State: "releasing", Delivered: true, StartedAt: now.Add(-4 * time.Minute), ReadyAt: now.Add(-3 * time.Minute),
		Cloud:            ctyunrental.Machine{ID: "vm", EIPID: "eip", Disks: []ctyunrental.Disk{{ID: "system"}}},
		LastTrafficBytes: 1680, TrafficThrough: sampleTime, TrafficVerified: true,
	}
	ctx := context.Background()
	h.advanceMachine(ctx, 38, &m, now)
	if cloud.trafficExpiry.IsZero() || time.Until(cloud.trafficExpiry) > ecsReleaseTrafficTimeout || !m.NextCheck.Equal(now) {
		t.Fatal("final sampling must have a short timeout and schedule release immediately")
	}
	h.advanceMachine(ctx, 38, &m, m.NextCheck)
	if cloud.releases != 1 || cloud.trafficCalls != 1 || m.LastTrafficBytes != 1680 || !m.TrafficThrough.Equal(sampleTime) {
		t.Fatal("a failed final sample must preserve the prior observation and allow release")
	}
}

func TestECSRentalReplacesLegacyTrafficBeforeEnforcingBudget(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	cloud := &ecsLifecycleCloud{traffic: ctyunrental.TrafficUsage{Bytes: 16, Through: now}}
	h := &ECSRentalHandler{cloud: cloud}
	m := ecsRentalMachine{State: "ready", Delivered: true, StartedAt: now.Add(-5 * time.Minute), ReadyAt: now.Add(-3 * time.Minute),
		Spec: ecsRentalMachineSpec{EgressBudgetGB: 1}, LastTrafficBytes: 2_000_000_000, TrafficThrough: now.Add(-time.Minute)}
	h.advanceMachine(t.Context(), 38, &m, now)
	if m.State != "ready" || !m.TrafficVerified || m.LastTrafficBytes != 16 || !cloud.trafficFrom.Equal(m.ReadyAt) {
		t.Fatalf("old IP-only estimate influenced the verified rental budget: %+v", m)
	}
	cloud.traffic = ctyunrental.TrafficUsage{Bytes: 1_000_000_000, Through: now.Add(time.Minute)}
	h.advanceMachine(t.Context(), 38, &m, now.Add(time.Minute))
	if m.State != "releasing" {
		t.Fatalf("verified traffic reaching the budget did not start reclamation: %+v", m)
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

func TestECSRentalRejectedProblemMapping(t *testing.T) {
	for _, tc := range []struct {
		name, provider, code, wantCode, wantText string
	}{
		{"no stock", "aliyun", "OperationDenied.NoStock", ecsProblemCreateRejectedNoStock, "无可用库存"},
		{"quota", "aliyun", "QuotaExceeded", ecsProblemCreateRejectedQuota, "配额或账号受限"},
		{"invalid", "aliyun", "InvalidParameter", ecsProblemCreateRejectedInvalid, "配置参数不被供应商支持"},
		{"other provider error", "aliyun", "OperationDenied.NoPermission", ecsProblemCreateRejected, "OperationDenied.NoPermission"},
		{"ctyun or unknown", "ctyun", "", ecsProblemCreateRejected, "未交付、未收费"},
		{"unavailable code", "aliyun", "unavailable", ecsProblemCreateRejected, "未交付、未收费"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code, text := ecsRejectedProblem(tc.provider, tc.code)
			if code != tc.wantCode || !strings.Contains(text, tc.wantText) || !strings.Contains(text, "未交付、未收费") {
				t.Fatalf("problem = %q / %q, want %q containing %q", code, text, tc.wantCode, tc.wantText)
			}
		})
	}
}

func TestECSRentalStatusOmitsConnectionDetails(t *testing.T) {
	readyAt := time.Date(2026, 12, 8, 3, 0, 0, 0, time.UTC)
	cloudIP := "203.0.113.17"
	hostKey := "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI-private-fingerprint"
	doc := ecsRentalDocument{Machines: []ecsRentalMachine{{
		State: "ready", Delivered: true, ReadyAt: readyAt, HardDeadline: readyAt.Add(time.Hour),
		Cloud: ctyunrental.Machine{IP: cloudIP, CreatedAt: readyAt}, HostKey: hostKey,
	}}}
	view := rentalView(store.ECSRental{State: "ready", MaxUnits: 10_000_000}, doc, readyAt.Add(time.Minute))
	machine := view["machines"].([]map[string]any)[0]
	for _, key := range []string{"ip", "port", "username", "ssh_host_key"} {
		if _, ok := machine[key]; ok {
			t.Errorf("status unexpectedly includes connection field %q: %+v", key, machine)
		}
	}
	payload, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	for _, privateValue := range []string{cloudIP, "root", hostKey} {
		if strings.Contains(string(payload), privateValue) {
			t.Errorf("status leaked private connection detail %q", privateValue)
		}
	}
}

func TestECSRentalViewEstimatesOnlyObservedTraffic(t *testing.T) {
	created := time.Date(2026, 12, 4, 5, 0, 0, 0, time.UTC)
	released := created.Add(2 * time.Minute)
	lease := store.ECSRental{State: store.ECSRentalAwaitingBill, MaxUnits: 45_955_000}
	doc := ecsRentalDocument{Machines: []ecsRentalMachine{{
		Cloud: ctyunrental.Machine{CreatedAt: created}, StartedAt: created.Add(-time.Minute), ReleasedAt: released,
		Delivered: true, MaxUnits: lease.MaxUnits, LastTrafficBytes: 128, TrafficThrough: released,
		Price: ctyunrental.Price{HourlyUnits: 36_200_000, TrafficUnitsPerGB: 36_000_000},
	}}}
	view := rentalView(lease, doc, released.Add(time.Hour))
	machine := view["machines"].([]map[string]any)[0]
	// Before ReadyAt was recorded, use StartedAt, not the provider's creation time.
	if machine["estimated_compute_units"] != int64(1_810_000) || machine["observed_egress_bytes"] != nil || view["estimated_units"] != nil || machine["estimated_egress_units"] != nil {
		t.Fatalf("legacy view must freeze compute after release and omit unverified traffic: %+v", view)
	}
	doc.Machines[0].LastTrafficBytes = 0
	doc.Machines[0].TrafficThrough = released.Add(-time.Minute)
	doc.Machines[0].TrafficVerified = true
	view = rentalView(lease, doc, released.Add(time.Hour))
	machine = view["machines"].([]map[string]any)[0]
	if machine["observed_egress_bytes"] != int64(0) || machine["estimated_egress_units"] != int64(0) || view["estimated_units"] != int64(1_810_000) || machine["egress_observed_through"] != doc.Machines[0].TrafficThrough {
		t.Fatalf("a sampled zero must be distinguishable from missing traffic: %+v", view)
	}
	doc.Machines[0].LastTrafficBytes = 207_461_294
	view = rentalView(lease, doc, released.Add(time.Hour))
	if view["estimated_units"] != int64(9_278_607) || view["charged_units"] != nil {
		t.Fatalf("expected monitoring estimate and no actual charge: %+v", view)
	}
	lease.State, lease.ChargedUnits = store.ECSRentalSettled, 5_000_000
	view = rentalView(lease, doc, released.Add(time.Hour))
	if view["estimated_units"] != nil || view["charged_units"] != int64(5_000_000) || view["released_units"] != int64(40_955_000) {
		t.Fatalf("expected settlement to show the actual charge and refund: %+v", view)
	}
}

type ecsOrderRecoveryCloud struct {
	ecsLifecycleCloud
	fromOrder ctyunrental.Machine
	lookups   int
}

func (c *ecsOrderRecoveryCloud) Find(context.Context, string) (ctyunrental.Machine, error) {
	return ctyunrental.Machine{}, errors.New("name lookup unavailable")
}

func (c *ecsOrderRecoveryCloud) FindByOrder(_ context.Context, _ string, order ctyunrental.Order) (ctyunrental.Machine, error) {
	c.lookups++
	if order.ID != "order-1" || c.fromOrder.ID == "" {
		return ctyunrental.Machine{}, ctyunrental.ErrNotFound
	}
	return c.fromOrder, nil
}

type ecsReplayCreateCloud struct {
	ecsCloud
	order      ctyunrental.Order
	createCall int
	token      string
	password   string
	privateKey string
}

func (c *ecsReplayCreateCloud) Find(context.Context, string) (ctyunrental.Machine, error) {
	return ctyunrental.Machine{}, ctyunrental.ErrNotFound
}

func (c *ecsReplayCreateCloud) Create(_ context.Context, _ ctyunrental.Spec, _ string, token, password, privateKey string) (ctyunrental.Order, error) {
	c.createCall++
	c.token, c.password, c.privateKey = token, password, privateKey
	return c.order, nil
}

func TestECSRentalCreateReplayStopsAtDeliveryCutoff(t *testing.T) {
	t.Setenv(botModelEncryptionKeyEnv, strings.Repeat("cd", 32))
	codec, err := newBotModelSecretCodecFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	st := &ecsLifecycleStore{current: store.ECSRental{ID: "ecs_test", UID: 38, State: store.ECSRentalProvisioning, ConfirmedAt: now, MachineCount: 1}}
	m := ecsRentalMachine{Name: "cats-rent-0123456789abcdef0123456789abcdef-01", State: "creating", StartedAt: now, CreateToken: "stable-create-token", CreateUncertain: true}
	cloud := &ecsReplayCreateCloud{order: ctyunrental.Order{ResourceID: "recovered-resource"}}
	h := &ECSRentalHandler{cloud: cloud, codec: codec, store: st}
	if err := h.prepareMachine(st.current.UID, &m); err != nil {
		t.Fatal(err)
	}
	h.advanceMachine(t.Context(), st.current.UID, &m, now.Add(ecsPollInterval))
	if cloud.createCall != 1 || cloud.token != m.CreateToken || cloud.password == "" || cloud.privateKey == "" || m.Order.ResourceID != "recovered-resource" || m.State != "provisioning" {
		t.Fatal("uncertain create was not replayed using the saved intent")
	}
	m.State, m.Order = "creating", ctyunrental.Order{}
	writeRentalTestDocument(t, st, ecsRentalDocument{Machines: []ecsRentalMachine{m}})
	if err := h.advanceRental(t.Context(), st.current, now.Add(ecsProvisionTTL), nil); err != nil {
		t.Fatal(err)
	}
	var doc ecsRentalDocument
	if err := json.Unmarshal(st.current.Document, &doc); err != nil {
		t.Fatal(err)
	}
	if cloud.createCall != 1 || doc.Machines[0].Ciphertext != "" || doc.Machines[0].State != "recovering" || st.current.State != store.ECSRentalReleasing {
		t.Fatal("expired delivery resubmitted a create, retained a credential, or stopped recovery")
	}
}

func TestECSRentalReviewContinuesDiscoveryAndReleasesLateInstance(t *testing.T) {
	var logs bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(previous) })
	now := time.Now().UTC().Truncate(time.Second)
	started := now.Add(-ecsRecoveryReviewAfter)
	st := &ecsLifecycleStore{current: store.ECSRental{ID: "ecs_review", UID: 38, State: "releasing", MachineCount: 1, ConfirmedAt: started}}
	writeRentalTestDocument(t, st, ecsRentalDocument{Machines: []ecsRentalMachine{{
		Name: "cats-rental-review", State: "recovering", StartedAt: started,
		Order: ctyunrental.Order{ID: "order-1"},
	}}})
	cloud := &ecsOrderRecoveryCloud{ecsLifecycleCloud: ecsLifecycleCloud{resourceGone: true}}
	st.current.MaxUnits = 156_495_000
	h := &ECSRentalHandler{store: st, cloud: cloud}
	step := func(at time.Time) ecsRentalDocument {
		t.Helper()
		if err := h.advanceRental(t.Context(), st.current, at, nil); err != nil {
			t.Fatal(err)
		}
		var doc ecsRentalDocument
		if err := json.Unmarshal(st.current.Document, &doc); err != nil {
			t.Fatal(err)
		}
		return doc
	}
	doc := step(now)
	pending := rentalView(st.current, doc, now)
	if pending["charged_units"] != nil || pending["released_units"] != nil {
		t.Fatal("status reported settlement before resource release was confirmed")
	}
	if got := doc.Machines[0]; got.ReviewReason != "create_outcome_unconfirmed" || !got.ReviewSince.Equal(now) || !st.next.Equal(now.Add(ecsReviewInterval)) || got.Billed {
		t.Fatalf("missing persisted review: %+v", got)
	}
	doc = step(st.next)
	if got := rentalView(st.current, doc, now)["machines"].([]map[string]any)[0]; got["review_reason"] != "create_outcome_unconfirmed" || got["review_since"] != now {
		t.Fatalf("missing review in status after retry: %+v", got)
	}
	cloud.fromOrder = ctyunrental.Machine{ID: "vm-1", Name: doc.Machines[0].Name, EIPID: "eip-1", Disks: []ctyunrental.Disk{{ID: "disk-1"}}}
	doc = step(st.next)
	if got := doc.Machines[0]; got.State != "releasing" || got.Cloud.ID != "vm-1" || !got.ReviewSince.IsZero() || cloud.lookups != 3 {
		t.Fatalf("late resource was not recovered by order: %+v", got)
	}
	doc = step(st.next)
	if st.current.State != "failed" || st.current.ChargedUnits != 0 || len(st.receipts) != 1 {
		t.Fatalf("undelivered instance did not settle after safe release: %+v", st.current)
	}
	settled := rentalView(st.current, doc, now)
	if settled["charged_units"] != int64(0) || settled["released_units"] != st.current.MaxUnits {
		t.Fatal("status did not report the full refund after safe release")
	}
	output := logs.String()
	if got := strings.Count(output, "quote_id=ecs_review machine_index=0 order_lookup=not_found name_lookup=lookup_failed"); got != 2 {
		t.Fatalf("expected one diagnostic for each unresolved attempt, got %d: %s", got, output)
	}
	if strings.Contains(output, "name lookup unavailable") {
		t.Fatal("provider error text leaked into recovery diagnostic")
	}
}

func TestECSRentalComputeStopsBeforeAttachmentCleanup(t *testing.T) {
	ready := time.Date(2026, 12, 4, 5, 0, 0, 0, time.UTC)
	gone := ready.Add(38_444 * time.Millisecond)
	diskGone := ready.Add(2_184_935 * time.Millisecond)
	m := ecsRentalMachine{
		State: "releasing", Delivered: true, StartedAt: ready.Add(-time.Minute), ReadyAt: ready,
		HardDeadline: ready.Add(10 * time.Minute), MaxUnits: 40_000_000,
		Price: ctyunrental.Price{HourlyUnits: 40_000_000, TrafficUnitsPerGB: 36_000_000},
		Cloud: ctyunrental.Machine{ID: "vm", CreatedAt: ready.Add(-time.Second), GoneAt: gone,
			EIPID: "eip", Disks: []ctyunrental.Disk{{ID: "system"}}},
	}
	cloud := &ecsLifecycleCloud{}
	h := &ECSRentalHandler{cloud: cloud}
	h.advanceMachine(t.Context(), 38, &m, gone)
	if m.State != "releasing" || m.Billed || !m.ReleasedAt.IsZero() || !m.NextCheck.Equal(gone.Add(ecsPollInterval)) {
		t.Fatalf("must continue checking attachments: %+v", m)
	}
	const want int64 = 422_223
	for _, at := range []time.Time{gone, ready.Add(30 * time.Minute)} {
		view := rentalView(store.ECSRental{State: store.ECSRentalReleasing}, ecsRentalDocument{Machines: []ecsRentalMachine{m}}, at)
		machine := view["machines"].([]map[string]any)[0]
		if machine["estimated_compute_units"] != want || machine["estimated_units"] != nil || view["estimated_units"] != nil {
			t.Fatalf("estimate at %v must freeze compute without assuming zero traffic: %+v", at, view)
		}
	}
	cloud.resourceGone = true
	m.Cloud.EIPGoneAt = diskGone.Add(-time.Minute)
	m.Cloud.Disks[0].GoneAt = diskGone
	h.advanceMachine(t.Context(), 38, &m, diskGone.Add(-time.Millisecond))
	if m.State != "awaiting_bill" || !m.ReleasedAt.Equal(diskGone) || !m.NextCheck.Equal(diskGone) {
		t.Fatalf("full release must still include the last disk: %+v", m)
	}
	h.advanceMachine(t.Context(), 38, &m, m.NextCheck)
	if m.ChargedUnits != want || m.BillSource != ecsBillSourceQuote || !m.ReleasedAt.Equal(diskGone) {
		t.Fatalf("quote settlement charged for attachment cleanup: %+v", m)
	}
}

func TestECSRentalQuotedUsageBounds(t *testing.T) {
	start := time.Date(2026, 12, 4, 5, 0, 0, 0, time.UTC)
	old, early, late := start.Add(-time.Second), start.Add(10*time.Second), start.Add(time.Minute)
	var zero time.Time
	for _, tc := range []struct {
		name                     string
		ready, started           time.Time
		gone, deadline, released time.Time
		cap, compute, total      int64
	}{
		{"deadline", start, old, late, early, late, 100, 10, 13},
		{"release", start, old, late, late, early, 100, 10, 13},
		{"legacy", zero, start, zero, zero, early, 100, 10, 13},
		{"stale observations", start, old, old, old, early, 100, 10, 13},
		{"stale release", start, old, early, late, old, 100, 10, 13},
		{"immediate loss", start, old, start, late, late, 100, 0, 3},
		{"compute cap", start, old, early, late, late, 8, 8, 8},
		{"total cap", start, old, early, late, late, 11, 10, 11},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := ecsRentalMachine{
				Delivered: true, StartedAt: tc.started, ReadyAt: tc.ready, HardDeadline: tc.deadline, ReleasedAt: tc.released,
				Cloud: ctyunrental.Machine{CreatedAt: old, GoneAt: tc.gone}, MaxUnits: tc.cap,
				Price:           ctyunrental.Price{HourlyUnits: 3600, TrafficUnitsPerGB: 3},
				TrafficVerified: true, TrafficThrough: early, LastTrafficBytes: 1_000_000_000,
			}
			view := rentalView(store.ECSRental{State: store.ECSRentalAwaitingBill}, ecsRentalDocument{Machines: []ecsRentalMachine{m}}, late)
			machine := view["machines"].([]map[string]any)[0]
			if machine["estimated_compute_units"] != tc.compute || machine["estimated_egress_units"] != int64(3) ||
				view["estimated_units"] != tc.total || m.estimatedSettlementUnits() != tc.total {
				t.Fatalf("estimate=%+v settlement=%d", view, m.estimatedSettlementUnits())
			}
		})
	}
	m := ecsRentalMachine{Delivered: true, MaxUnits: 100, Price: ctyunrental.Price{HourlyUnits: 3600}, ReleasedAt: late}
	if m.estimatedSettlementUnits() != 0 {
		t.Fatal("missing start must not produce a charge")
	}
	m.ReadyAt, m.ReleasedAt = start, old
	if m.estimatedSettlementUnits() != 0 {
		t.Fatal("missing valid endpoint must not produce a charge")
	}
}

func TestECSRentalSettlesFromQuoteWhenTheProviderBillIsNotPublished(t *testing.T) {
	now := time.Now().UTC()
	cloud := &ecsLifecycleCloud{}
	h := &ECSRentalHandler{cloud: cloud}
	m := ecsRentalMachine{
		State: "awaiting_bill", Delivered: true, ReadyAt: now.Add(-45 * time.Minute), ReleasedAt: now,
		MaxUnits: 200_000_000,
		Price:    ctyunrental.Price{HourlyUnits: 40_000_000, TrafficUnitsPerGB: 36_000_000},
		// Egress is billed pro rata: 2.5 GB at the per-gigabyte rate.
		LastTrafficBytes: 2_500_000_000,
	}
	h.advanceMachine(t.Context(), 38, &m, now)
	want := int64(30_000_000 + 90_000_000)
	if m.State != "done" || !m.Billed || m.ChargedUnits != want || m.BillSource != ecsBillSourceQuote || !m.NextCheck.Equal(now.Add(ecsBillInterval)) {
		t.Fatalf("quote settlement mismatch: state=%s charged=%d source=%s want=%d", m.State, m.ChargedUnits, m.BillSource, want)
	}
	capped := m
	capped.MaxUnits = 12_345_678
	capped.State, capped.Billed, capped.ChargedUnits, capped.BillSource = "awaiting_bill", false, 0, ""
	h.advanceMachine(t.Context(), 38, &capped, now)
	if capped.ChargedUnits != 12_345_678 {
		t.Fatalf("settlement must respect the approved cap: %+v", capped)
	}
	cloud.bill = ctyunrental.Bill{Complete: true, Units: 150}
	billed := m
	billed.State, billed.Billed, billed.ChargedUnits, billed.BillSource = "awaiting_bill", false, 0, ""
	billed.MaxUnits = 100
	h.advanceMachine(t.Context(), 38, &billed, now)
	if billed.ChargedUnits != 100 || billed.BillSource != ecsBillSourceCloud || billed.State != "done" {
		t.Fatalf("a published provider bill must win over the estimate: %+v", billed)
	}
}

type ecsUndeliveredCloud struct {
	ecsCloud
	err error
}

func (c ecsUndeliveredCloud) Find(context.Context, string) (ctyunrental.Machine, error) {
	if c.err != nil {
		return ctyunrental.Machine{}, c.err
	}
	return ctyunrental.Machine{}, ctyunrental.ErrNotFound
}

func (c ecsUndeliveredCloud) FindByOrder(context.Context, string, ctyunrental.Order) (ctyunrental.Machine, error) {
	if c.err != nil {
		return ctyunrental.Machine{}, c.err
	}
	return ctyunrental.Machine{}, ctyunrental.ErrNotFound
}

func TestECSRentalUndeliveredSettlementStopsHoldingCredits(t *testing.T) {
	cases := []struct {
		name        string
		startedAgo  time.Duration
		cloud       ecsUndeliveredCloud
		wantState   string
		wantMachine string
		wantBilled  bool
	}{
		{"conclusive absence after the wait refunds", ecsUndeliveredSettleAfter + time.Minute, ecsUndeliveredCloud{}, store.ECSRentalFailed, "done", true},
		{"absence before the wait keeps reviewing", ecsUndeliveredSettleAfter - time.Hour, ecsUndeliveredCloud{}, store.ECSRentalReleasing, "recovering", false},
		{"inconclusive lookup never refunds", ecsUndeliveredSettleAfter + time.Minute, ecsUndeliveredCloud{err: errors.New("name lookup unavailable")}, store.ECSRentalReleasing, "recovering", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Now().UTC()
			started := now.Add(-tc.startedAgo)
			st := &ecsLifecycleStore{current: store.ECSRental{ID: "ecs_undelivered", UID: 38, State: store.ECSRentalReleasing, MachineCount: 1, ConfirmedAt: started, MaxUnits: 40_000_000}}
			writeRentalTestDocument(t, st, ecsRentalDocument{Machines: []ecsRentalMachine{{
				Name: "cats-rent-0123456789abcdef0123456789abcdef-01", State: "recovering", StartedAt: started,
				Order: ctyunrental.Order{ID: "order-1"},
			}}})
			h := &ECSRentalHandler{store: st, cloud: tc.cloud}
			if err := h.advanceRental(t.Context(), st.current, now, nil); err != nil {
				t.Fatal(err)
			}
			var doc ecsRentalDocument
			if err := json.Unmarshal(st.current.Document, &doc); err != nil {
				t.Fatal(err)
			}
			if got := doc.Machines[0]; st.current.State != tc.wantState || got.State != tc.wantMachine || got.Billed != tc.wantBilled {
				t.Fatalf("unexpected outcome: rental=%s machine=%+v", st.current.State, got)
			}
			if tc.wantState == store.ECSRentalFailed {
				if st.current.ChargedUnits != 0 || doc.Machines[0].ChargedUnits != 0 || len(st.receipts) != 1 {
					t.Fatalf("undelivered rental must refund the whole reservation: %+v", st.current)
				}
				view := rentalView(st.current, doc, now)
				if view["charged_units"] != int64(0) || view["released_units"] != st.current.MaxUnits {
					t.Fatalf("status must report the full refund: %+v", view)
				}
			} else if doc.Machines[0].ReviewSince.IsZero() {
				t.Fatalf("unresolved rental must stay in review instead of settling: %+v", doc.Machines[0])
			}
			if doc.Machines[0].Ciphertext != "" {
				t.Fatal("recovery must keep the rental credential cleared")
			}
		})
	}
}

type ecsOrderFailedCloud struct {
	ecsCloud
}

func (c ecsOrderFailedCloud) Find(context.Context, string) (ctyunrental.Machine, error) {
	return ctyunrental.Machine{}, ctyunrental.ErrNotFound
}

func (c ecsOrderFailedCloud) FindByOrder(context.Context, string, ctyunrental.Order) (ctyunrental.Machine, error) {
	return ctyunrental.Machine{}, ctyunrental.ErrOrderFailed
}

func TestECSRentalFailedProviderOrderRefundsWithoutWaiting(t *testing.T) {
	now := time.Now().UTC()
	started := now.Add(-2 * time.Minute)
	st := &ecsLifecycleStore{current: store.ECSRental{ID: "ecs_order_failed", UID: 38, State: store.ECSRentalReleasing, MachineCount: 1, ConfirmedAt: started, MaxUnits: 55_895_000}}
	writeRentalTestDocument(t, st, ecsRentalDocument{Machines: []ecsRentalMachine{{
		Name: "cats-rent-0123456789abcdef0123456789abcdef-01", State: "recovering", StartedAt: started,
		Order: ctyunrental.Order{ID: "order-1"},
	}}})
	h := &ECSRentalHandler{store: st, cloud: ecsOrderFailedCloud{}}
	if err := h.advanceRental(t.Context(), st.current, now, nil); err != nil {
		t.Fatal(err)
	}
	var doc ecsRentalDocument
	if err := json.Unmarshal(st.current.Document, &doc); err != nil {
		t.Fatal(err)
	}
	if st.current.State != store.ECSRentalFailed || st.current.ChargedUnits != 0 {
		t.Fatalf("a failed provider order must settle immediately with a full refund: %+v", st.current)
	}
	if got := doc.Machines[0]; got.State != "done" || !got.Billed || got.ChargedUnits != 0 || got.ProblemCode != ecsProblemOrderNotCreated {
		t.Fatalf("machine was not closed as undelivered: %+v", got)
	}
	if len(st.receipts) != 1 || !strings.Contains(string(st.receipts[0].Payload), "云主机订单未生成实例") {
		t.Fatalf("failed receipt must include the failure reason: %+v", st.receipts)
	}
}

func TestRentalSSHHopsConfiguration(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		want    int
		wantErr bool
	}{
		{"empty", "", 0, false},
		{"single hop", `[{"addr":"10.0.0.1:22","user":"root","key_path":"/tmp/k"}]`, 1, false},
		{"invalid json", `{`, 0, true},
		{"incomplete hop", `[{"addr":"10.0.0.1:22"}]`, 0, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			hops, err := parseRentalSSHHops(tc.raw)
			if (err != nil) != tc.wantErr || len(hops) != tc.want {
				t.Fatalf("unexpected parse result: hops=%d err=%v", len(hops), err)
			}
		})
	}
}

func TestRentalSSHPrivateAddressNeedsHops(t *testing.T) {
	t.Setenv(rentalSSHHopsEnv, "")
	if err := probeRentalSSH(t.Context(), "192.168.3.9", "secret", ""); err == nil {
		t.Fatal("a private target must not be probed without a bastion chain")
	}
	if err := probeRentalSSH(t.Context(), "not-an-address", "secret", ""); err == nil {
		t.Fatal("an invalid target must be rejected")
	}
}

func TestECSRentalRemindsBeforeExpiryWhenRequested(t *testing.T) {
	now := time.Now().UTC()
	st := &ecsLifecycleStore{current: store.ECSRental{
		ID: "ecs_" + strings.Repeat("b", 32), UID: 38, NotifyBotUID: 982,
		State: store.ECSRentalProvisioning, MachineCount: 1, MaxUnits: 21_000_000, ConfirmedAt: now,
	}}
	h := &ECSRentalHandler{store: st, cloud: &ecsLifecycleCloud{}}
	writeRentalTestDocument(t, st, ecsRentalDocument{AllowPartial: true, GraceSeconds: 30, Machines: []ecsRentalMachine{{
		Name: "cats-rent-test-1", State: "verified", Ciphertext: "test-secret", MaxUnits: 12_000_000,
		Spec:  ecsRentalMachineSpec{DurationSeconds: 600, RemindBeforeSeconds: 300},
		Cloud: ctyunrental.Machine{ID: "vm", EIPID: "eip", Disks: []ctyunrental.Disk{{ID: "system"}}},
	}}})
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
	if m := doc.Machines[0]; m.State != "ready" || !m.RemindAt.Equal(m.DueAt.Add(-300*time.Second)) {
		t.Fatalf("the requested reminder was not scheduled: %+v", m)
	}
	due, remindAt := doc.Machines[0].DueAt, doc.Machines[0].RemindAt
	doc = advance(remindAt.Add(time.Second))
	if m := doc.Machines[0]; !m.EarlyReminded || m.Reminded || m.State != "ready" {
		t.Fatalf("the early reminder must fire once before the term ends without releasing: %+v", m)
	}
	if len(st.receipts) != 2 || st.receipts[1].Status != "expiring_soon" || st.receipts[1].NotifyBotUID != 982 {
		t.Fatalf("the early reminder receipt is missing or misdirected: %+v", st.receipts)
	}
	if st.next.After(due) {
		t.Fatalf("next wake %s must not skip past the due time %s", st.next, due)
	}
	advance(remindAt.Add(2 * time.Second))
	if len(st.receipts) != 2 {
		t.Fatalf("the early reminder must be delivered exactly once: %+v", st.receipts)
	}
}

type ecsPrivateDeliveryCloud struct {
	ecsCloud
	machine ctyunrental.Machine
}

func (c *ecsPrivateDeliveryCloud) Find(context.Context, string) (ctyunrental.Machine, error) {
	return c.machine, nil
}

// A private-only rental has no public address. Requiring one for delivery kept
// such machines provisioning until the delivery window expired, even though the
// instance, its private IP and its disks were all present.
func TestECSRentalDeliversPrivateMachineThroughItsPrivateAddress(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	cloud := &ecsPrivateDeliveryCloud{machine: ctyunrental.Machine{
		ID: "vm-private", ResourceID: "compute-private", Name: "cats-rent-private-01", Internal: true, PrivateIP: "192.168.3.9",
		Disks: []ctyunrental.Disk{{ID: "sys", System: true, Packaged: true, Type: "SSD", SizeGB: 40}},
	}}
	h.cloud = cloud
	var probed string
	h.sshReady = func(_ context.Context, target, _, _ string) error {
		probed = target
		return nil
	}
	m := ecsRentalMachine{Name: cloud.machine.Name, State: "provisioning", Spec: ecsRentalMachineSpec{Spec: ctyunrental.Spec{SystemDiskType: "SSD", SystemDiskGB: 40}, DurationSeconds: 600}}
	if err := h.prepareMachine(38, &m); err != nil {
		t.Fatal(err)
	}

	h.advanceMachine(context.Background(), 38, &m, now)
	if m.State != "verified" {
		t.Fatalf("a ready private machine was not verified: state=%s problem=%s", m.State, m.Problem)
	}
	if probed != "192.168.3.9" {
		t.Fatalf("delivery probe did not use the private address: %q", probed)
	}
}

func TestECSRentalKeepsPrivateMachineUnverifiedWithoutAnAddress(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	cloud := &ecsPrivateDeliveryCloud{machine: ctyunrental.Machine{
		ID: "vm-private", ResourceID: "compute-private", Name: "cats-rent-private-02", Internal: true,
		Disks: []ctyunrental.Disk{{ID: "sys", System: true, Packaged: true, Type: "SSD", SizeGB: 40}},
	}}
	h.cloud = cloud
	probed := false
	h.sshReady = func(context.Context, string, string, string) error {
		probed = true
		return nil
	}
	m := ecsRentalMachine{Name: cloud.machine.Name, State: "provisioning", Spec: ecsRentalMachineSpec{Spec: ctyunrental.Spec{SystemDiskType: "SSD", SystemDiskGB: 40}, DurationSeconds: 600}}
	if err := h.prepareMachine(38, &m); err != nil {
		t.Fatal(err)
	}

	h.advanceMachine(context.Background(), 38, &m, now)
	if m.State != "provisioning" || probed {
		t.Fatalf("a private machine without an address must wait: state=%s probed=%t", m.State, probed)
	}
}

func TestRentalSSHProbeDetailMasksAddresses(t *testing.T) {
	probeErr := errors.New("dial tcp 192.168.3.77:22: connect: no route to host")
	detail := rentalSSHProbeDetail(probeErr)
	if strings.Contains(detail, "192.168.3.77") || !strings.Contains(detail, "<addr>") {
		t.Fatalf("probe detail leaked an address: %q", detail)
	}
	if category := rentalSSHProbeCategory(probeErr); category != "no_route" {
		t.Fatalf("unexpected category %q", category)
	}
	if category := rentalSSHProbeCategory(errors.New("ssh: rejected: administratively prohibited (open failed)")); category != "forwarding_blocked" {
		t.Fatalf("unexpected forwarding category %q", category)
	}
	if category := rentalSSHProbeCategory(errors.New("knownhosts: key is unknown")); category != "host_key" {
		t.Fatalf("unexpected host key category %q", category)
	}
	if empty := rentalSSHProbeDetail(nil); empty != "" {
		t.Fatalf("nil error produced a detail: %q", empty)
	}
}
