package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/openchat/openchat/server/store"
)

type commercialModelCreditBalanceTestStore struct {
	*commercialOpsTestStore
	account *store.ModelCreditAccount
	err     error
}

func (s *commercialModelCreditBalanceTestStore) GetModelCreditAccount(context.Context, int64) (*store.ModelCreditAccount, error) {
	if s.err != nil {
		return nil, s.err
	}
	if s.account == nil {
		return nil, store.ErrModelCreditNotFound
	}
	return s.account, nil
}

func TestCommercialOpsModelCreditBalance(t *testing.T) {
	ledger := &commercialModelCreditBalanceTestStore{
		commercialOpsTestStore: newCommercialOpsTestStore(),
		account: &store.ModelCreditAccount{UID: 42, MonthlyUnits: 1_000_000, FrozenMonthlyUnits: 9_000_000,
			GiftUnits: 2_000_000, PaidUnits: 3_000_000, DebtUnits: 250_000},
	}
	admin := NewAccountAdminHandler(commercialModelCreditGrantTestUsers{}, nil, nil, ledger)
	read := NewCommercialOpsHandler(admin, commercialOpsTestVerifier{service: AccountService{Slug: "relay", Scopes: []string{commercialOpsReadScope}}}, ledger)
	get := func(query string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		read.HandleModelCreditBalance(rec, commercialOpsRequest(http.MethodGet, "/api/account/commercial-ops/model-credit-balance"+query, ""))
		return rec
	}

	rec := get("?uid=42")
	if rec.Code != http.StatusOK {
		t.Fatalf("HTTP %d, want 200: %s", rec.Code, rec.Body)
	}
	var got commercialModelCreditBuckets
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body)
	}
	if got.UID != 42 || got.MonthlyUnits != 1_000_000 || got.FrozenMonthlyUnits != 9_000_000 ||
		got.GiftUnits != 2_000_000 || got.PaidUnits != 3_000_000 || got.DebtUnits != 250_000 ||
		got.SpendableUnits != 6_000_000 || got.UnitsPerCredit != store.ModelCreditUnitsPerCredit {
		t.Fatalf("unexpected buckets: %+v", got)
	}

	ledger.account = nil
	if rec = get("?uid=42"); rec.Code != http.StatusOK {
		t.Fatalf("missing account should answer zeros, got %d: %s", rec.Code, rec.Body)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got.SpendableUnits != 0 || got.MonthlyUnits != 0 {
		t.Fatalf("missing account: %+v err=%v", got, err)
	}

	if rec = get(""); rec.Code != http.StatusBadRequest {
		t.Fatalf("missing uid: HTTP %d, want 400", rec.Code)
	}
	if rec = get("?uid=abc"); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad uid: HTTP %d, want 400", rec.Code)
	}

	ledger.err = context.DeadlineExceeded
	if rec = get("?uid=42"); rec.Code != http.StatusInternalServerError {
		t.Fatalf("ledger error: HTTP %d, want 500", rec.Code)
	}
}
