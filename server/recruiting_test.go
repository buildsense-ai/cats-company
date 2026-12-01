package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
	"golang.org/x/crypto/bcrypt"
)

const recruitingTestOrigin = "https://www.catsco.cn"
const recruitingTestID = "b7d214eb-5a53-4c18-91dd-abec1d2caabc"

type recruitingTestStore struct {
	record      store.RecruitingApplication
	fingerprint string
	file        []byte
	updatedBy   int64
	err         error
}

func (s *recruitingTestStore) SaveRecruitingApplication(_ context.Context, submission store.RecruitingSubmission) (bool, error) {
	if s.err != nil {
		return false, s.err
	}
	if s.record.ID != "" {
		if s.fingerprint != submission.Fingerprint {
			return false, store.ErrRecruitingSubmissionConflict
		}
		return false, nil
	}
	file, err := submission.OpenFiles[0]()
	if err != nil {
		return false, err
	}
	defer file.Close()
	s.file, err = io.ReadAll(file)
	if err != nil {
		return false, err
	}
	s.record, s.fingerprint = submission.Application, submission.Fingerprint
	return true, nil
}

func (s *recruitingTestStore) ListRecruitingApplications(context.Context) ([]store.RecruitingApplication, error) {
	return []store.RecruitingApplication{s.record}, nil
}

func (s *recruitingTestStore) UpdateRecruitingApplicationStatus(_ context.Context, id, status string, userID int64) (store.RecruitingApplication, error) {
	if s.record.ID != id {
		return store.RecruitingApplication{}, store.ErrRecruitingApplicationNotFound
	}
	s.record.Status, s.updatedBy = status, userID
	return s.record, nil
}

func (s *recruitingTestStore) ReadRecruitingAttachment(_ context.Context, id string, index int) (store.RecruitingAttachment, []byte, error) {
	if s.record.ID != id || index != 0 {
		return store.RecruitingAttachment{}, nil, store.ErrRecruitingApplicationNotFound
	}
	return s.record.Attachments[index], s.file, nil
}

type recruitingTestUsers struct {
	admin *types.User
	other *types.User
}

func (u recruitingTestUsers) GetUser(id int64) (*types.User, error) {
	for _, user := range []*types.User{u.admin, u.other} {
		if user.ID == id {
			return user, nil
		}
	}
	return nil, nil
}

func (u recruitingTestUsers) GetUserByEmail(email string) (*types.User, error) {
	if email == "recruiter@example.com" {
		return u.admin, nil
	}
	return nil, nil
}

func (u recruitingTestUsers) GetUserByUsername(name string) (*types.User, error) {
	for _, user := range []*types.User{u.admin, u.other} {
		if user.Username == name {
			return user, nil
		}
	}
	return nil, nil
}

func recruitingTestRequest(method, endpoint, payload string) *http.Request {
	req := httptest.NewRequest(method, recruitingTestOrigin+endpoint, strings.NewReader(payload))
	req.Header.Set("Origin", recruitingTestOrigin)
	return req
}

func recruitingTestSubmission(t *testing.T, jobID, content string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	fields := map[string]string{
		"jobId": jobID, "requestId": recruitingTestID, "previewConsent": "on",
		"name": "示例候选人", "country": "中国", "phone": "138 0000 0000", "email": "candidate@example.com",
		"github": "https://github.com/example", "strengths": "两段\r\n文字",
	}
	for key, value := range fields {
		if err := writer.WriteField(key, value); err != nil {
			t.Fatal(err)
		}
	}
	if content != "" {
		file, err := writer.CreateFormFile("attachments", "简历.pdf")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.WriteString(file, content)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, recruitingTestOrigin+"/api/recruiting/applications", &body)
	req.Header.Set("Origin", recruitingTestOrigin)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	return req
}

func TestRecruitingAdministratorConfig(t *testing.T) {
	users := recruitingTestUsers{
		admin: &types.User{ID: 5, Username: "recruiter", AccountType: types.AccountHuman},
		other: &types.User{ID: 6, Username: "ordinary-user", AccountType: types.AccountHuman},
	}
	handler, err := NewRecruitingHandler(&recruitingTestStore{}, users, "[]", " recruiter@example.com ")
	if err != nil {
		t.Fatal(err)
	}
	if !handler.recruiterAllowed(users.admin) || handler.recruiterAllowed(users.other) {
		t.Fatal("configured email must authorize only the resolved account")
	}
	if handler.recruiterAllowed(&types.User{ID: 7, Username: "recruiter", Email: "recruiter@example.com"}) {
		t.Fatal("authorization must remain bound to the resolved account ID")
	}
	if _, err := NewRecruitingHandler(&recruitingTestStore{}, users, "[]", "missing@example.com"); err == nil {
		t.Fatal("unknown administrator must invalidate the configuration")
	}
}

func TestRecruitingHTTPFlow(t *testing.T) {
	password, err := bcrypt.GenerateFromPassword([]byte("test-password"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	users := recruitingTestUsers{
		admin: &types.User{ID: 5, Username: "recruiter", PassHash: password},
		other: &types.User{ID: 6, Username: "ordinary-user", PassHash: password},
	}
	memory := &recruitingTestStore{}
	handler, err := NewRecruitingHandler(memory, users, `[{"id":"ai-app-development","title":"AI应用开发"}]`, "recruiter")
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/recruiting/openings", handler.HandleOpenings)
	mux.HandleFunc("POST /api/recruiting/applications", handler.HandleSubmit)
	mux.HandleFunc("POST /api/recruiting/session", handler.HandleSession)
	mux.HandleFunc("DELETE /api/recruiting/session", handler.HandleSession)
	mux.HandleFunc("GET /api/recruiting/admin/applications", handler.HandleApplications)
	mux.HandleFunc("PATCH /api/recruiting/admin/applications/{id}", handler.HandleUpdateStatus)
	mux.HandleFunc("GET /api/recruiting/admin/applications/{id}/attachments/{index}", handler.HandleAttachment)
	check := func(req *http.Request, status int) *httptest.ResponseRecorder {
		t.Helper()
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, req)
		if response.Code != status {
			t.Fatalf("%s %s returned %d, want %d: %s", req.Method, req.URL.Path, response.Code, status, response.Body)
		}
		return response
	}

	adminPath := "/api/recruiting/admin/applications"
	check(recruitingTestRequest(http.MethodGet, adminPath, ""), 401)
	check(recruitingTestRequest(http.MethodPost, "/api/recruiting/session", `{"account":"ordinary-user","password":"test-password"}`), 401)
	check(recruitingTestRequest(http.MethodGet, "/api/recruiting/openings", ""), 200)
	missingAttachment := check(recruitingTestSubmission(t, "ai-app-development", ""), 400)
	if !strings.Contains(missingAttachment.Body.String(), "请至少上传一个附件。") || memory.record.ID != "" {
		t.Fatal("a submission without an attachment must be rejected before saving")
	}
	check(recruitingTestSubmission(t, "unpublished-job", "%PDF-1.4"), 400)
	check(recruitingTestSubmission(t, "ai-app-development", "invalid PDF"), 400)
	memory.err = errors.New("storage offline")
	check(recruitingTestSubmission(t, "ai-app-development", "%PDF-1.4"), 503)
	memory.err = nil
	unsafe := recruitingTestSubmission(t, "ai-app-development", "%PDF-1.4")
	unsafe.Header.Set("Origin", "https://unrelated.example")
	check(unsafe, 403)

	content := "%PDF-1.4\nrecruiting test"
	check(recruitingTestSubmission(t, "ai-app-development", content), 201)
	check(recruitingTestSubmission(t, "ai-app-development", content), 200)
	check(recruitingTestSubmission(t, "ai-app-development", content+" differs"), 409)
	if memory.record.JobTitle != "AI应用开发" || memory.record.Strengths != "两段\r\n文字" {
		t.Fatalf("incorrect persisted fields: %#v", memory.record)
	}
	attachmentPath := adminPath + "/" + recruitingTestID + "/attachments/0"
	check(recruitingTestRequest(http.MethodGet, attachmentPath, ""), 401)

	login := check(recruitingTestRequest(http.MethodPost, "/api/recruiting/session",
		`{"account":"recruiter@example.com","password":"test-password"}`), 200)
	cookies := login.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].Secure || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode {
		t.Fatal("missing scoped recruiting cookie")
	}
	if _, err := ParseToken(cookies[0].Value); err == nil {
		t.Fatal("recruiting token was accepted as a workspace token")
	}
	authorized := func(method, endpoint, body string) *http.Request {
		req := recruitingTestRequest(method, endpoint, body)
		req.AddCookie(cookies[0])
		return req
	}
	var inbox struct {
		Records []store.RecruitingApplication `json:"records"`
	}
	if err := json.Unmarshal(check(authorized(http.MethodGet, adminPath, ""), 200).Body.Bytes(), &inbox); err != nil ||
		len(inbox.Records) != 1 || inbox.Records[0].Status != "new" {
		t.Fatalf("unexpected inbox: %#v %v", inbox, err)
	}
	download := check(authorized(http.MethodGet, attachmentPath, ""), 200)
	if download.Body.String() != content || !strings.HasPrefix(download.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatal("protected attachment was changed or was served inline")
	}
	check(authorized(http.MethodPatch, adminPath+"/"+recruitingTestID, `{"status":"archived"}`), 200)
	if memory.record.Status != "archived" || memory.updatedBy != users.admin.ID {
		t.Fatal("status or auditing user was not stored")
	}
	logout := check(authorized(http.MethodDelete, "/api/recruiting/session", ""), 200)
	if logout.Result().Cookies()[0].MaxAge != -1 {
		t.Fatal("logout did not clear the cookie")
	}
	users.admin.State = 1
	check(authorized(http.MethodGet, attachmentPath, ""), 403)
}
