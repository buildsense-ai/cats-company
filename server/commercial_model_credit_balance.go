package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/openchat/openchat/server/store"
)

// commercialModelCreditBalanceStore reads one account's credit buckets.
type commercialModelCreditBalanceStore interface {
	GetModelCreditAccount(context.Context, int64) (*store.ModelCreditAccount, error)
}

// commercialModelCreditBuckets is the operator-facing breakdown. Relay only
// knows how much credit was spent, so the ledger page needs CatsCompany to say
// where the remaining balance lives: monthly package, gift, paid or debt.
type commercialModelCreditBuckets struct {
	UID                int64 `json:"uid"`
	UnitsPerCredit     int64 `json:"units_per_credit"`
	MonthlyUnits       int64 `json:"monthly_units,string"`
	FrozenMonthlyUnits int64 `json:"frozen_monthly_units,string"`
	GiftUnits          int64 `json:"gift_units,string"`
	PaidUnits          int64 `json:"paid_units,string"`
	DebtUnits          int64 `json:"debt_units,string"`
	SpendableUnits     int64 `json:"spendable_units,string"`
}

// HandleModelCreditBalance exposes the per-bucket balances for one account.
func (h *CommercialOpsHandler) HandleModelCreditBalance(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	h.forward(w, r, "model_credit_balance", "user", h.admin.handleCommercialModelCreditBalance)
}

func (h *AccountAdminHandler) handleCommercialModelCreditBalance(w http.ResponseWriter, r *http.Request) {
	ledger, ok := h.commercial.(commercialModelCreditBalanceStore)
	if !ok {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "点数账本暂不可用"})
		return
	}
	uid, err := commercialModelCreditBalanceUID(r)
	if err != nil || uid <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "uid 无效"})
		return
	}
	account, err := ledger.GetModelCreditAccount(r.Context(), uid)
	if err != nil && !errors.Is(err, store.ErrModelCreditNotFound) {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取点数账本失败"})
		return
	}
	response := commercialModelCreditBuckets{UID: uid, UnitsPerCredit: store.ModelCreditUnitsPerCredit}
	if account != nil {
		response.MonthlyUnits = account.MonthlyUnits
		response.FrozenMonthlyUnits = account.FrozenMonthlyUnits
		response.GiftUnits = account.GiftUnits
		response.PaidUnits = account.PaidUnits
		response.DebtUnits = account.DebtUnits
		response.SpendableUnits = account.SpendableUnits()
	}
	writeJSON(w, http.StatusOK, response)
}

func commercialModelCreditBalanceUID(r *http.Request) (int64, error) {
	raw := strings.TrimSpace(r.URL.Query().Get("uid"))
	if raw == "" {
		return 0, errors.New("uid is required")
	}
	return strconv.ParseInt(raw, 10, 64)
}
