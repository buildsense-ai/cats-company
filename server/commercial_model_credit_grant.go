package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// The relay console sends units as a JSON integer from a JavaScript number.
const maxCommercialModelCreditGrantUnits int64 = 1<<53 - 1

type commercialModelCreditGrantStore interface {
	HasModelCreditAccess(context.Context, int64) (bool, error)
	GetModelCreditAccount(context.Context, int64) (*store.ModelCreditAccount, error)
	GrantModelCredits(context.Context, store.ModelCreditGrantInput) (*store.ModelCreditAccount, error)
}

type commercialModelCreditGrantRequest struct {
	UID         int64  `json:"uid"`
	Units       int64  `json:"units"`
	Bucket      string `json:"bucket"`
	OperationID string `json:"operation_id"`
	Preview     bool   `json:"preview"`
}

type commercialModelCreditBalance struct {
	UID            int64 `json:"uid"`
	SpendableUnits int64 `json:"spendable_units,string"`
	DebtUnits      int64 `json:"debt_units,string"`
}

type commercialModelCreditGrantPreview struct {
	commercialModelCreditBalance
	Bucket        string `json:"bucket"`
	RepayUnits    int64  `json:"repay_units,string"`
	CreditedUnits int64  `json:"credited_units,string"`
}

// commercialModelCreditGrantBucket 解析运营可选的点数类型。套餐积分（monthly）
// 由套餐/订单发放并绑定月度额度批次，运营只能发放赠送（不抵欠费、随账户长期有效）
// 与付费（优先抵扣欠费）两种桶；空值保持历史行为按付费桶处理。
func commercialModelCreditGrantBucket(raw string) (string, bool) {
	bucket := strings.ToLower(strings.TrimSpace(raw))
	if bucket == "" {
		return store.ModelCreditBucketPaid, true
	}
	normalized, ok := store.NormalizeModelCreditGrantBucket(bucket)
	if !ok || normalized == store.ModelCreditBucketMonthly {
		return "", false
	}
	return normalized, true
}

func (h *CommercialOpsHandler) HandleModelCreditGrants(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	h.forward(w, r, "model_credit_grants", "user", h.admin.handleCommercialModelCreditGrant)
}

func (h *AccountAdminHandler) handleCommercialModelCreditGrant(w http.ResponseWriter, r *http.Request) {
	ledger, ok := h.commercial.(commercialModelCreditGrantStore)
	if !ok || h.users == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "点数账本暂不可用"})
		return
	}
	var req commercialModelCreditGrantRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil || decoder.Decode(new(json.RawMessage)) != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "点数发放请求格式错误"})
		return
	}
	operationID := strings.TrimSpace(req.OperationID)
	bucket, bucketOK := commercialModelCreditGrantBucket(req.Bucket)
	in := store.ModelCreditGrantInput{
		UID: req.UID, Bucket: bucket, Units: req.Units,
		IdempotencyKey: "operator-" + operationID,
	}
	if !bucketOK {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "积分类型只能选择赠送（gift）或付费（paid）"})
		return
	}
	if operationID == "" || req.Units > maxCommercialModelCreditGrantUnits || in.Validate() != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请提供有效的 UID、发放点数和操作编号"})
		return
	}
	user, err := h.users.GetUser(in.UID)
	if err != nil {
		writeCommercialModelCreditGrantError(w, in.UID, err)
		return
	}
	if user == nil || user.State != 0 || (user.AccountType != types.AccountHuman && user.AccountType != "") {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "未找到可发放的用户账户"})
		return
	}
	ctx := r.Context()
	permitted, err := ledger.HasModelCreditAccess(ctx, in.UID)
	if err != nil {
		writeCommercialModelCreditGrantError(w, in.UID, err)
		return
	}
	if !permitted {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "该账户当前没有新套餐点数使用资格"})
		return
	}
	if req.Preview {
		account, err := ledger.GetModelCreditAccount(ctx, in.UID)
		if errors.Is(err, store.ErrModelCreditNotFound) {
			account, err = &store.ModelCreditAccount{UID: in.UID}, nil
		}
		if err != nil {
			writeCommercialModelCreditGrantError(w, in.UID, err)
			return
		}
		repay, credited, ok := store.PlanModelCreditGrant(*account, in.Bucket, in.Units)
		if !ok {
			writeCommercialModelCreditGrantError(w, in.UID, store.ErrModelCreditInvalid)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"preview": commercialModelCreditGrantPreview{
			commercialModelCreditBalance: modelCreditBalanceForOperator(account),
			Bucket:                       in.Bucket, RepayUnits: repay, CreditedUnits: credited,
		}})
		return
	}
	account, err := ledger.GrantModelCredits(ctx, in)
	if err != nil {
		writeCommercialModelCreditGrantError(w, in.UID, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "bucket": in.Bucket, "account": modelCreditBalanceForOperator(account)})
}

func modelCreditBalanceForOperator(account *store.ModelCreditAccount) commercialModelCreditBalance {
	return commercialModelCreditBalance{UID: account.UID, SpendableUnits: account.SpendableUnits(), DebtUnits: account.DebtUnits}
}

func writeCommercialModelCreditGrantError(w http.ResponseWriter, uid int64, err error) {
	switch {
	case errors.Is(err, store.ErrModelCreditInvalid):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "发放点数超出可处理范围"})
	case errors.Is(err, store.ErrModelCreditConflict):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "操作编号已用于另一笔发放"})
	default:
		log.Printf("commercial model credit grant uid=%d: %v", uid, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "点数账本请求失败，请使用原操作编号重试"})
	}
}
