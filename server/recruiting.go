package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/mail"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
	"golang.org/x/crypto/bcrypt"
)

const (
	recruitingCookie    = "catsco_recruiting"
	recruitingIssuer    = "catsco-recruiting"
	recruitingLifetime  = 8 * time.Hour
	recruitingFileMaxMB = 30
	recruitingFileMax   = recruitingFileMaxMB << 20
)

var (
	recruitingRequestID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	recruitingJobID     = regexp.MustCompile(`^[a-z][a-z0-9-]{0,99}$`)
	recruitingGitHub    = regexp.MustCompile(`^/[A-Za-z0-9-]+(?:/|$)`)
)

type RecruitingJob struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

type recruitingUsers interface {
	GetUser(int64) (*types.User, error)
	GetUserByUsername(string) (*types.User, error)
	GetUserByEmail(string) (*types.User, error)
}

type RecruitingHandler struct {
	store       store.RecruitingStore
	users       recruitingUsers
	jobs        []RecruitingJob
	jobTitles   map[string]string
	recruiters  map[int64]struct{}
	submissions chan struct{}
}

func lookupRecruitingUser(users recruitingUsers, account string) (*types.User, error) {
	if strings.Contains(account, "@") {
		return users.GetUserByEmail(account)
	}
	return users.GetUserByUsername(account)
}

func NewRecruitingHandler(database store.RecruitingStore, users recruitingUsers, openingsJSON, accounts string) (*RecruitingHandler, error) {
	h := &RecruitingHandler{
		store: database, users: users, jobs: []RecruitingJob{}, jobTitles: make(map[string]string),
		recruiters: make(map[int64]struct{}), submissions: make(chan struct{}, 4),
	}
	for index, account := range strings.Split(accounts, ",") {
		account = strings.TrimSpace(account)
		if account == "" {
			continue
		}
		user, err := lookupRecruitingUser(users, account)
		if err != nil {
			return nil, fmt.Errorf("unable to read recruiting administrator at position %d", index+1)
		}
		if user == nil || user.ID <= 0 || user.State != 0 || user.AccountType == types.AccountBot || user.AccountType == types.AccountService {
			return nil, fmt.Errorf("recruiting administrator at position %d must be an active CatsCo user", index+1)
		}
		h.recruiters[user.ID] = struct{}{}
	}
	if strings.TrimSpace(openingsJSON) != "" {
		var jobs []RecruitingJob
		if err := json.Unmarshal([]byte(openingsJSON), &jobs); err != nil {
			return nil, errors.New("CATSCO_RECRUITING_OPENINGS must be a JSON array of jobs")
		}
		for _, job := range jobs {
			job.Title = strings.TrimSpace(job.Title)
			if !recruitingJobID.MatchString(job.ID) || job.Title == "" || utf8.RuneCountInString(job.Title) > 120 {
				return nil, errors.New("invalid job in CATSCO_RECRUITING_OPENINGS")
			}
			if _, exists := h.jobTitles[job.ID]; exists {
				return nil, errors.New("duplicate job ID in CATSCO_RECRUITING_OPENINGS")
			}
			h.jobs = append(h.jobs, job)
			h.jobTitles[job.ID] = job.Title
		}
	}
	if len(h.jobs) > 0 && len(h.recruiters) == 0 {
		return nil, errors.New("recruiting requires at least one authorized recruiter before opening jobs")
	}
	return h, nil
}

func recruitingHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Del("Access-Control-Allow-Origin")
	w.Header().Del("Access-Control-Allow-Credentials")
}

func recruitingError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"message": message})
}

func recruitingSameOrigin(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("Origin") == "https://"+r.Host {
		return true
	}
	recruitingError(w, http.StatusForbidden, "请从官网访问招聘服务。")
	return false
}

func (h *RecruitingHandler) HandleOpenings(w http.ResponseWriter, _ *http.Request) {
	recruitingHeaders(w)
	writeJSON(w, http.StatusOK, map[string]any{"jobs": h.jobs})
}

func (h *RecruitingHandler) recruiterAllowed(user *types.User) bool {
	if user == nil || user.State != 0 {
		return false
	}
	_, allowed := h.recruiters[user.ID]
	return allowed
}

func (h *RecruitingHandler) recruiter(r *http.Request) (*types.User, int) {
	cookie, err := r.Cookie(recruitingCookie)
	if err != nil {
		return nil, http.StatusUnauthorized
	}
	claims := &JWTClaims{}
	token, err := jwt.ParseWithClaims(cookie.Value, claims, func(*jwt.Token) (any, error) {
		return jwtSecret, nil
	}, jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer(recruitingIssuer), jwt.WithExpirationRequired())
	if err != nil || !token.Valid || claims.TokenType != recruitingIssuer || claims.UID <= 0 {
		return nil, http.StatusUnauthorized
	}
	user, err := h.users.GetUser(claims.UID)
	if err != nil {
		return nil, http.StatusServiceUnavailable
	}
	if !h.recruiterAllowed(user) {
		return nil, http.StatusForbidden
	}
	return user, 0
}

func setRecruitingCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: recruitingCookie, Value: value, Path: "/api/recruiting/",
		Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: maxAge,
	})
}

func (h *RecruitingHandler) HandleSession(w http.ResponseWriter, r *http.Request) {
	recruitingHeaders(w)
	if r.Method == http.MethodGet {
		_, status := h.recruiter(r)
		if status == http.StatusServiceUnavailable {
			recruitingError(w, status, "暂时无法检查登录状态。")
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"signedIn": status == 0})
		return
	}
	if !recruitingSameOrigin(w, r) {
		return
	}
	if r.Method == http.MethodDelete {
		setRecruitingCookie(w, "", -1)
		writeJSON(w, http.StatusOK, map[string]bool{"signedIn": false})
		return
	}
	if len(h.recruiters) == 0 {
		recruitingError(w, http.StatusServiceUnavailable, "招聘后台尚未开通。")
		return
	}
	var request LoginRequest
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		recruitingError(w, http.StatusBadRequest, "请输入账号和密码。")
		return
	}
	account := strings.TrimSpace(request.Account)
	var user *types.User
	if account != "" && len(account) <= 254 && request.Password != "" && len(request.Password) <= 72 {
		user, _ = lookupRecruitingUser(h.users, account)
	}
	if user == nil || bcrypt.CompareHashAndPassword(user.PassHash, []byte(request.Password)) != nil || !h.recruiterAllowed(user) {
		recruitingError(w, http.StatusUnauthorized, "账号、密码或招聘后台权限有误。")
		return
	}
	now := time.Now()
	claims := JWTClaims{TokenType: recruitingIssuer, UID: user.ID, RegisteredClaims: jwt.RegisteredClaims{
		Issuer: recruitingIssuer, IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(recruitingLifetime)),
	}}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(jwtSecret)
	if err != nil {
		recruitingError(w, http.StatusInternalServerError, "暂时无法登录，请稍后重试。")
		return
	}
	setRecruitingCookie(w, token, int(recruitingLifetime.Seconds()))
	writeJSON(w, http.StatusOK, map[string]bool{"signedIn": true})
}

func recruitingField(form *multipart.Form, field string, limit int, required bool) (string, error) {
	values := form.Value[field]
	if len(values) == 0 && !required {
		return "", nil
	}
	if len(values) != 1 {
		return "", errors.New("请检查必填项和资料长度。")
	}
	value := strings.TrimSpace(values[0])
	if (value == "" && required) || !utf8.ValidString(value) || strings.IndexByte(value, 0) >= 0 || utf8.RuneCountInString(value) > limit {
		return "", errors.New("请检查必填项和资料长度。")
	}
	return value, nil
}

func recruitingFileFingerprint(header *multipart.FileHeader, name string) ([]byte, error) {
	file, err := header.Open()
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var signature [512]byte
	n, err := io.ReadFull(file, signature[:])
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return nil, err
	}
	sniffed := http.DetectContentType(signature[:n])
	ext := strings.ToLower(path.Ext(name))
	if !(ext == ".pdf" && sniffed == "application/pdf" ||
		ext == ".png" && sniffed == "image/png" ||
		(ext == ".jpeg" || ext == ".jpg") && sniffed == "image/jpeg") {
		return nil, errors.New("附件须为 PDF、JPEG 或 PNG。")
	}
	hash := sha256.New()
	_, _ = hash.Write(signature[:n])
	read, err := io.Copy(hash, io.LimitReader(file, recruitingFileMax+1-int64(n)))
	if err != nil || read+int64(n) != header.Size {
		return nil, errors.New("无法读取附件。")
	}
	return hash.Sum(nil), nil
}

func (h *RecruitingHandler) submission(form *multipart.Form) (store.RecruitingSubmission, error) {
	var submission store.RecruitingSubmission
	record := &submission.Application
	var err error
	if record.ID, err = recruitingField(form, "requestId", 36, true); err != nil || !recruitingRequestID.MatchString(record.ID) {
		return submission, errors.New("无效的投递编号。")
	}
	record.JobID, err = recruitingField(form, "jobId", 100, true)
	record.JobTitle = h.jobTitles[record.JobID]
	if err != nil || record.JobTitle == "" {
		return submission, errors.New("该岗位当前未开放投递。")
	}
	if confirmation, err := recruitingField(form, "previewConsent", 2, true); err != nil || confirmation != "on" {
		return submission, errors.New("请确认填写的信息无误。")
	}
	fields := []struct {
		name     string
		limit    int
		target   *string
		required bool
	}{
		{"name", 100, &record.Name, true}, {"country", 100, &record.Country, true},
		{"phone", 40, &record.Phone, true}, {"email", 254, &record.Email, true},
		{"github", 2048, &record.GitHub, false}, {"strengths", 4000, &record.Strengths, false},
	}
	for _, field := range fields {
		*field.target, err = recruitingField(form, field.name, field.limit, field.required)
		if err != nil {
			return submission, err
		}
	}
	email, err := mail.ParseAddress(record.Email)
	if err != nil || email.Address != record.Email {
		return submission, errors.New("请输入有效的邮箱地址。")
	}
	if record.GitHub != "" {
		link, err := url.Parse(record.GitHub)
		if err != nil || link.Scheme != "https" || link.User != nil ||
			!(strings.EqualFold(link.Host, "github.com") || strings.EqualFold(link.Host, "www.github.com")) ||
			!recruitingGitHub.MatchString(link.Path) {
			return submission, errors.New("请输入有效的 GitHub 链接。")
		}
	}
	files := form.File["attachments"]
	if len(files) == 0 {
		return submission, errors.New("请至少上传一个附件。")
	}
	if len(files) > 3 || len(form.File) > 1 {
		return submission, errors.New("最多添加 3 个附件。")
	}
	record.Attachments = make([]store.RecruitingAttachment, 0, len(files))
	fingerprints := make([][]byte, 0, len(files))
	for index, header := range files {
		if header.Size <= 0 || header.Size > recruitingFileMax {
			return submission, fmt.Errorf("附件需非空，每个最大 %d MB。", recruitingFileMaxMB)
		}
		name := path.Base(strings.ReplaceAll(header.Filename, "\\", "/"))
		name = strings.Map(func(r rune) rune {
			if unicode.IsControl(r) {
				return '_'
			}
			return r
		}, name)
		if utf8.RuneCountInString(name) > 180 {
			return submission, errors.New("附件名称过长。")
		}
		fingerprint, err := recruitingFileFingerprint(header, name)
		if err != nil {
			return submission, err
		}
		fingerprints = append(fingerprints, fingerprint)
		record.Attachments = append(record.Attachments, store.RecruitingAttachment{Index: index, Name: name, Size: header.Size})
		submission.OpenFiles = append(submission.OpenFiles, func() (io.ReadCloser, error) { return header.Open() })
	}
	hash := sha256.New()
	// Use only candidate-provided data and file bytes for retry identity.
	recordForHash := *record
	recordForHash.JobTitle = ""
	if err := json.NewEncoder(hash).Encode(recordForHash); err != nil {
		return submission, err
	}
	for _, fingerprint := range fingerprints {
		_, _ = hash.Write(fingerprint)
	}
	submission.Fingerprint = hex.EncodeToString(hash.Sum(nil))
	record.SubmittedAt = time.Now().UTC()
	record.Status = "new"
	return submission, nil
}

func (h *RecruitingHandler) HandleSubmit(w http.ResponseWriter, r *http.Request) {
	recruitingHeaders(w)
	if !recruitingSameOrigin(w, r) {
		return
	}
	if len(h.jobs) == 0 {
		recruitingError(w, http.StatusServiceUnavailable, "目前没有开放投递的岗位。")
		return
	}
	select {
	case h.submissions <- struct{}{}:
		defer func() { <-h.submissions }()
	default:
		recruitingError(w, http.StatusServiceUnavailable, "当前投递较多，请稍后重试。")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 3*recruitingFileMax+(128<<10))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			recruitingError(w, http.StatusRequestEntityTooLarge, "申请资料超过大小限制。")
		} else {
			recruitingError(w, http.StatusBadRequest, "无法读取申请资料，请重试。")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	submission, err := h.submission(r.MultipartForm)
	if err != nil {
		recruitingError(w, http.StatusBadRequest, err.Error())
		return
	}
	created, err := h.store.SaveRecruitingApplication(r.Context(), submission)
	if errors.Is(err, store.ErrRecruitingSubmissionConflict) {
		recruitingError(w, http.StatusConflict, "投递编号已使用，请重新打开投递页。")
		return
	}
	if err != nil {
		recruitingError(w, http.StatusServiceUnavailable, "申请未保存，请稍后重试。")
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, map[string]string{"id": submission.Application.ID})
}

func (h *RecruitingHandler) requireRecruiter(w http.ResponseWriter, r *http.Request) *types.User {
	recruitingHeaders(w)
	user, status := h.recruiter(r)
	switch status {
	case http.StatusUnauthorized:
		recruitingError(w, status, "请先登录招聘后台。")
	case http.StatusForbidden:
		recruitingError(w, status, "当前账号没有招聘后台权限。")
	case http.StatusServiceUnavailable:
		recruitingError(w, status, "暂时无法检查登录状态。")
	}
	return user
}

func (h *RecruitingHandler) HandleApplications(w http.ResponseWriter, r *http.Request) {
	if h.requireRecruiter(w, r) == nil {
		return
	}
	records, err := h.store.ListRecruitingApplications(r.Context())
	if err != nil {
		recruitingError(w, http.StatusServiceUnavailable, "暂时无法读取投递。")
		return
	}
	jobs := append([]RecruitingJob{}, h.jobs...)
	openJobIDs := make([]string, 0, len(h.jobs))
	knownJobs := make(map[string]bool)
	for _, job := range h.jobs {
		knownJobs[job.ID] = true
		openJobIDs = append(openJobIDs, job.ID)
	}
	for _, record := range records {
		if !knownJobs[record.JobID] {
			knownJobs[record.JobID] = true
			jobs = append(jobs, RecruitingJob{ID: record.JobID, Title: record.JobTitle})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": jobs, "openJobIds": openJobIDs, "records": records})
}

func (h *RecruitingHandler) HandleUpdateStatus(w http.ResponseWriter, r *http.Request) {
	user := h.requireRecruiter(w, r)
	if user == nil || !recruitingSameOrigin(w, r) {
		return
	}
	id := r.PathValue("id")
	if !recruitingRequestID.MatchString(id) {
		recruitingError(w, http.StatusNotFound, "找不到该申请。")
		return
	}
	var request struct {
		Status string `json:"status"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil ||
		request.Status != "new" && request.Status != "contacted" && request.Status != "archived" {
		recruitingError(w, http.StatusBadRequest, "请选择有效的处理状态。")
		return
	}
	record, err := h.store.UpdateRecruitingApplicationStatus(r.Context(), id, request.Status, user.ID)
	if errors.Is(err, store.ErrRecruitingApplicationNotFound) {
		recruitingError(w, http.StatusNotFound, "找不到该申请。")
		return
	}
	if err != nil {
		recruitingError(w, http.StatusServiceUnavailable, "状态未保存，请稍后重试。")
		return
	}
	writeJSON(w, http.StatusOK, record)
}

func (h *RecruitingHandler) HandleAttachment(w http.ResponseWriter, r *http.Request) {
	if h.requireRecruiter(w, r) == nil {
		return
	}
	id := r.PathValue("id")
	index, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || index < 0 || index > 2 || !recruitingRequestID.MatchString(id) {
		recruitingError(w, http.StatusNotFound, "找不到该附件。")
		return
	}
	attachment, content, err := h.store.ReadRecruitingAttachment(r.Context(), id, index)
	if errors.Is(err, store.ErrRecruitingApplicationNotFound) {
		recruitingError(w, http.StatusNotFound, "找不到该附件。")
		return
	}
	if err != nil || int64(len(content)) != attachment.Size {
		recruitingError(w, http.StatusServiceUnavailable, "暂时无法下载附件。")
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": attachment.Name}))
	w.Header().Set("Content-Length", fmt.Sprint(attachment.Size))
	_, _ = w.Write(content)
}
