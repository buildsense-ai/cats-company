package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

type commercialModelCreditGrantTestStore struct {
	*commercialOpsTestStore
	permitted bool
	account   *store.ModelCreditAccount
	grants    []store.ModelCreditGrantInput
	grantErr  error
}

func (s *commercialModelCreditGrantTestStore) HasModelCreditAccess(context.Context, int64) (bool, error) {
	return s.permitted, nil
}

func (s *commercialModelCreditGrantTestStore) GetModelCreditAccount(context.Context, int64) (*store.ModelCreditAccount, error) {
	if s.account == nil {
		return nil, store.ErrModelCreditNotFound
	}
	return s.account, nil
}

func (s *commercialModelCreditGrantTestStore) GrantModelCredits(_ context.Context, in store.ModelCreditGrantInput) (*store.ModelCreditAccount, error) {
	s.grants = append(s.grants, in)
	return s.account, s.grantErr
}

type commercialModelCreditGrantTestUsers struct{ accountTestUserLookup }

func (commercialModelCreditGrantTestUsers) GetUser(uid int64) (*types.User, error) {
	switch uid {
	case 42:
		return &types.User{AccountType: types.AccountHuman}, nil
	case 43:
		return &types.User{AccountType: types.AccountBot}, nil
	default:
		return nil, nil
	}
}

func TestCommercialOpsModelCreditGrant(t *testing.T) {
	ledger := &commercialModelCreditGrantTestStore{commercialOpsTestStore: newCommercialOpsTestStore(), permitted: true,
		account: &store.ModelCreditAccount{UID: 42, MonthlyUnits: 1_000_000, FrozenMonthlyUnits: 9_000_000, DebtUnits: 250_000},
	}
	admin := NewAccountAdminHandler(commercialModelCreditGrantTestUsers{}, nil, nil, ledger)
	write := NewCommercialOpsHandler(admin, commercialOpsTestVerifier{service: AccountService{Slug: "relay", Scopes: []string{commercialOpsWriteScope}}}, ledger)
	read := NewCommercialOpsHandler(admin, commercialOpsTestVerifier{service: AccountService{Slug: "relay", Scopes: []string{commercialOpsReadScope}}}, ledger)
	const endpoint = "/api/account/commercial-ops/model-credit-grants"
	const applyBody = `{"uid":42,"units":2000001,"operation_id":"test-credit"}`
	post := func(h *CommercialOpsHandler, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		h.HandleModelCreditGrants(rec, commercialOpsRequest(http.MethodPost, endpoint, body))
		if rec.Code != status {
			t.Fatalf("HTTP %d, want %d: %s", rec.Code, status, rec.Body)
		}
		return rec
	}

	post(read, applyBody, http.StatusForbidden)
	for _, body := range []string{
		`{"uid":42,"units":0,"operation_id":"test-credit"}`,
		`{"uid":42,"units":1.1,"operation_id":"test-credit"}`,
		`{"uid":42,"units":9007199254740992,"operation_id":"test-credit"}`,
		`{"uid":42,"units":1,"operation_id":""}`,
		`{"uid":42,"units":1,"operation_id":"bad key"}`,
		applyBody + ` {}`,
	} {
		post(write, body, http.StatusBadRequest)
	}
	post(write, strings.Replace(applyBody, `"uid":42`, `"uid":43`, 1), http.StatusNotFound)
	ledger.permitted = false
	post(write, applyBody, http.StatusConflict)
	ledger.permitted = true

	previewBody := strings.TrimSuffix(applyBody, "}") + `,"preview":true}`
	rec := post(write, previewBody, http.StatusOK)
	var preview struct {
		Preview commercialModelCreditGrantPreview
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &preview); err != nil ||
		preview.Preview.UID != 42 || preview.Preview.SpendableUnits != 1_000_000 || preview.Preview.DebtUnits != 250_000 ||
		preview.Preview.RepayUnits != 250_000 || preview.Preview.CreditedUnits != 1_750_001 {
		t.Fatalf("unexpected preview: %s, err=%v", rec.Body, err)
	}
	ledger.account = nil
	rec = post(write, previewBody, http.StatusOK)
	if !strings.Contains(rec.Body.String(), `"credited_units":"2000001"`) || len(ledger.grants) != 0 {
		t.Fatalf("preview for a new account: %s, grants=%+v", rec.Body, ledger.grants)
	}

	ledger.account = &store.ModelCreditAccount{UID: 42, PaidUnits: 1_750_001, MonthlyUnits: 1_000_000}
	rec = post(write, applyBody, http.StatusOK)
	if !strings.Contains(rec.Body.String(), `"spendable_units":"2750001"`) {
		t.Fatalf("unexpected applied balance: %s", rec.Body)
	}
	post(write, applyBody, http.StatusOK)
	want := store.ModelCreditGrantInput{UID: 42, Bucket: store.ModelCreditBucketPaid, Units: 2_000_001, IdempotencyKey: "operator-test-credit"}
	if len(ledger.grants) != 2 || ledger.grants[0] != want || ledger.grants[1] != want {
		t.Fatalf("grant and retry should use the same ledger operation: %+v", ledger.grants)
	}
	ledger.grantErr = store.ErrModelCreditConflict
	post(write, applyBody, http.StatusConflict)
	audit := ledger.events[len(ledger.events)-1]
	if audit.Service != "relay" || audit.Action != "model_credit_grants" || audit.TargetRef != "42" || audit.StatusCode != http.StatusConflict {
		t.Fatalf("unexpected audit event: %+v", audit)
	}
}

func TestCommercialOpsModelCreditGrantBucketSelection(t *testing.T) {
	ledger := &commercialModelCreditGrantTestStore{commercialOpsTestStore: newCommercialOpsTestStore(), permitted: true,
		account: &store.ModelCreditAccount{UID: 42, MonthlyUnits: 1_000_000, DebtUnits: 250_000},
	}
	admin := NewAccountAdminHandler(commercialModelCreditGrantTestUsers{}, nil, nil, ledger)
	write := NewCommercialOpsHandler(admin, commercialOpsTestVerifier{service: AccountService{Slug: "relay", Scopes: []string{commercialOpsWriteScope}}}, ledger)
	const endpoint = "/api/account/commercial-ops/model-credit-grants"
	post := func(body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		write.HandleModelCreditGrants(rec, commercialOpsRequest(http.MethodPost, endpoint, body))
		if rec.Code != status {
			t.Fatalf("HTTP %d, want %d: %s", rec.Code, status, rec.Body)
		}
		return rec
	}

	// 套餐积分由套餐/订单发放，运营发放不接受 monthly 或债务桶。
	for _, body := range []string{
		`{"uid":42,"units":1,"bucket":"monthly","operation_id":"bucket-monthly"}`,
		`{"uid":42,"units":1,"bucket":"debt","operation_id":"bucket-debt"}`,
	} {
		post(body, http.StatusBadRequest)
	}
	if len(ledger.grants) != 0 {
		t.Fatalf("rejected buckets must not reach the ledger: %+v", ledger.grants)
	}

	rec := post(`{"uid":42,"units":2000001,"bucket":"gift","operation_id":"bucket-gift","preview":true}`, http.StatusOK)
	var preview struct {
		Preview commercialModelCreditGrantPreview
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &preview); err != nil {
		t.Fatalf("preview body: %s, err=%v", rec.Body, err)
	}
	// 赠送积分不抵扣欠费（P0-2.5），预览必须如实显示 repay=0。
	if preview.Preview.Bucket != store.ModelCreditBucketGift || preview.Preview.RepayUnits != 0 ||
		preview.Preview.CreditedUnits != 2_000_001 || len(ledger.grants) != 0 {
		t.Fatalf("unexpected gift preview: %s, grants=%+v", rec.Body, ledger.grants)
	}

	rec = post(`{"uid":42,"units":2000001,"bucket":"GIFT","operation_id":"bucket-gift"}`, http.StatusOK)
	want := store.ModelCreditGrantInput{UID: 42, Bucket: store.ModelCreditBucketGift, Units: 2_000_001, IdempotencyKey: "operator-bucket-gift"}
	if !strings.Contains(rec.Body.String(), `"bucket":"gift"`) || len(ledger.grants) != 1 || ledger.grants[0] != want {
		t.Fatalf("gift grant: %s, grants=%+v", rec.Body, ledger.grants)
	}
}
