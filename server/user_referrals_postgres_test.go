package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/db/postgres"
	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func TestUserReferralHTTPAgainstPostgres(t *testing.T) {
	dsn := os.Getenv("CATS_PG_TEST_DSN")
	if dsn == "" {
		t.Skip("set CATS_PG_TEST_DSN for the PostgreSQL referral HTTP contract")
	}
	dbURL, err := url.Parse(dsn)
	if err != nil || (dbURL.Scheme != "postgres" && dbURL.Scheme != "postgresql") {
		t.Fatal("CATS_PG_TEST_DSN must be an isolated PostgreSQL URL")
	}
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close() })
	schema := fmt.Sprintf("cats_referral_http_%d", time.Now().UnixNano())
	if _, err := admin.Exec(`CREATE SCHEMA ` + schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec(`DROP SCHEMA ` + schema + ` CASCADE`); err != nil {
			t.Error(err)
		}
	})
	query := dbURL.Query()
	query.Set("search_path", schema)
	dbURL.RawQuery = query.Encode()
	db := &postgres.Adapter{}
	if err := db.Open(dbURL.String()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := db.CreateSchema(); err != nil {
		t.Fatal(err)
	}
	const rewardUnits = 4_000 * store.ModelCreditUnitsPerCredit
	if _, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: store.UserReferralPlanSlug, Name: "入门版", PriceFen: 3900, Currency: "CNY",
		SaleState: "public", DurationDays: 30, PlanTier: 1, ModelCreditUnits: rewardUnits,
		CloudWorkerIncluded: true, CloudWorkerBillingMode: types.CloudWorkerMonthly,
		CloudWorkerDeploymentProfile: types.CloudWorkerPackedShared,
		CloudWorkerRuntimePlan:       types.CloudWorkerRuntimeLight, CloudWorkerRetentionDays: 7,
	}); err != nil {
		t.Fatalf("seed V1 referral reward plan: %v", err)
	}

	owner := &types.User{Username: "referral-owner", AccountType: types.AccountHuman, PassHash: []byte("test")}
	ownerID, err := db.CreateUser(owner)
	if err != nil {
		t.Fatal(err)
	}
	tokenFor := func(uid int64, username string) string {
		t.Helper()
		token, err := GenerateToken(uid, username, "")
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	handler := NewUserHandler(db)
	workerEnsures := make(chan int64, 1)
	handler.SetReferralWorkerEnsure(func(uid int64) { workerEnsures <- uid })
	referralHandler := OwnerMiddlewareWithDB(db)(handler.HandleUserReferrals)
	call := func(method, path, token string, want int) store.UserReferralStatus {
		t.Helper()
		req := httptest.NewRequest(method, path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		referralHandler(rec, req)
		if rec.Code != want {
			t.Fatalf("%s %s: status=%d want=%d body=%s", method, path, rec.Code, want, rec.Body.String())
		}
		var status store.UserReferralStatus
		if want == http.StatusOK {
			if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
				t.Fatal(err)
			}
		}
		return status
	}
	const path = "/api/user-referrals"
	call(http.MethodGet, path, "", http.StatusUnauthorized)
	ownerToken := tokenFor(ownerID, owner.Username)
	invites := call(http.MethodPost, path+"/codes", ownerToken, http.StatusOK)
	if !invites.CanInvite || invites.Limit != 5 || len(invites.Codes) != 1 {
		t.Fatalf("unexpected invitations after generation: %+v", invites)
	}

	const email, verification = "referral-invitee@example.com", "523190"
	storeVerificationCode(email, verification, time.Now().Add(time.Minute).Unix(), verificationPurposeRegister)
	t.Cleanup(func() { deleteVerificationCode(email, verificationPurposeRegister) })
	body := map[string]string{"email": email, "password": "test-password", "code": verification,
		"referral_code": strings.ToLower(invites.Codes[0].Code)}
	if rec := performUserRequest(t, handler.HandleRegister, body); rec.Code != http.StatusOK {
		t.Fatalf("referral registration: status=%d body=%s", rec.Code, rec.Body.String())
	}
	invitee, err := db.GetUserByEmail(email)
	if err != nil || invitee == nil {
		t.Fatalf("registration missing from database: %v", err)
	}
	modelConfig := NewBotModelConfigHandler(db, db)
	modelConfig.SetCommercialQuotaSource(db, true, nil)
	for _, model := range []struct {
		id      string
		allowed bool
	}{
		{deepSeekPublicModelID, true},
		{"minimax-m3", false},
		{"glm-5.3-flash", false},
		{"gpt-6.1-sol", false},
	} {
		allowed, err := modelConfig.catalogModelAllowed(context.Background(), invitee.ID, model.id)
		if err != nil || allowed != model.allowed {
			t.Fatalf("V1 model %s: allowed=%v want=%v err=%v", model.id, allowed, model.allowed, err)
		}
	}
	select {
	case uid := <-workerEnsures:
		if uid != invitee.ID {
			t.Fatalf("worker provisioned for %d, want %d", uid, invitee.ID)
		}
	case <-time.After(time.Second):
		t.Fatal("registration did not schedule Worker provisioning")
	}
	if rec := performUserRequest(t, handler.HandleRegister, body); rec.Code != http.StatusBadRequest {
		t.Fatalf("duplicate registration: status=%d", rec.Code)
	}
	inviteeToken := tokenFor(invitee.ID, invitee.Username)
	call(http.MethodPost, path+"/onboarding", inviteeToken, http.StatusConflict)
	profileReq := httptest.NewRequest(http.MethodPost, "/api/me/update", strings.NewReader(`{"display_name":"Referral invitee"}`))
	profileReq.Header.Set("Authorization", "Bearer "+inviteeToken)
	profileRec := httptest.NewRecorder()
	OwnerMiddlewareWithDB(db)(handler.HandleUpdateMe)(profileRec, profileReq)
	if profileRec.Code != http.StatusOK || !strings.Contains(profileRec.Body.String(), `"display_name":"Referral invitee"`) {
		t.Fatalf("update invitee profile: status=%d body=%s", profileRec.Code, profileRec.Body.String())
	}
	call(http.MethodPost, path+"/onboarding", inviteeToken, http.StatusConflict)
	call(http.MethodPost, path+"/codes", inviteeToken, http.StatusForbidden)
	status := call(http.MethodGet, path, inviteeToken, http.StatusOK)
	if status.CanInvite || status.Limit != 0 || len(status.Codes) != 0 ||
		status.Trial == nil || status.Trial.OnboardingClaimed || status.Trial.OnboardingEligible {
		t.Fatalf("unexpected reward after profile save: %+v", status)
	}
	account, err := db.GetModelCreditAccount(context.Background(), invitee.ID)
	if err != nil || account == nil || account.MonthlyUnits != rewardUnits || account.GiftUnits != 0 {
		t.Fatalf("expected the V1 starter reward credits: account=%+v err=%v", account, err)
	}
	invites = call(http.MethodGet, path, ownerToken, http.StatusOK)
	if len(invites.Codes) != 1 || !invites.Codes[0].Redeemed || invites.Codes[0].RewardCredits != 0 {
		t.Fatalf("unexpected invitation after redemption: %+v", invites)
	}
}
