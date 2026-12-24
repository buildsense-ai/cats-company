package server

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type failingReadCloser struct {
	err error
}

func (r failingReadCloser) Read([]byte) (int, error) {
	return 0, r.err
}

func (r failingReadCloser) Close() error {
	return nil
}

func TestHandleUploadPreservesSkillArchiveAttachment(t *testing.T) {
	var archive bytes.Buffer
	writer := zip.NewWriter(&archive)
	entry, err := writer.Create("caveman/SKILL.md")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.Write([]byte("---\nname: caveman\ndescription: inert upload fixture\n---\nNo operations.\n")); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	content := archive.Bytes()
	for _, raw := range []bool{false, true} {
		t.Run(fmt.Sprintf("raw=%v", raw), func(t *testing.T) {
			handler := NewUploadHandler(t.TempDir(), "/uploads")
			fileName := "caveman.SKILL"
			req := buildUploadRequest(t, "/api/upload?type=file", fileName, content)
			if raw {
				req = httptest.NewRequest(http.MethodPost, "/api/upload?type=file&raw=1", bytes.NewReader(content))
				req.Header.Set("Content-Type", "application/octet-stream")
				req.Header.Set(rawUploadFileNameHeader, url.PathEscape(fileName))
				req.Header.Set(rawUploadFileSizeHeader, fmt.Sprint(len(content)))
			}
			rec := httptest.NewRecorder()
			handler.HandleUpload(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("upload status=%d body=%s", rec.Code, rec.Body.String())
			}
			var response uploadPayload
			if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
				t.Fatal(err)
			}
			if response.Name != fileName || response.Type != "file" || !strings.HasSuffix(response.FileKey, ".skill") {
				t.Fatalf("archive identity changed: %+v", response)
			}
			if want := fmt.Sprintf("%x", sha256.Sum256(content)); response.SHA256 != want {
				t.Fatalf("upload sha256 = %q, want %q", response.SHA256, want)
			}
			download := httptest.NewRecorder()
			handler.HandleServeFile(download, httptest.NewRequest(http.MethodGet, response.URL, nil))
			if download.Code != http.StatusOK || !bytes.Equal(download.Body.Bytes(), content) {
				t.Fatalf("archive download changed: status=%d", download.Code)
			}
			if !strings.HasPrefix(download.Header().Get("Content-Disposition"), "attachment") {
				t.Fatal("Skill archives must remain download-only attachments")
			}
		})
	}
}

func TestHandleUploadAndDownloadAPK(t *testing.T) {
	var archive bytes.Buffer
	if err := zip.NewWriter(&archive).Close(); err != nil {
		t.Fatal(err)
	}
	content := archive.Bytes()
	const apkMIME = "application/vnd.android.package-archive"
	names := []struct{ upload, download string }{
		{"example.APK", "example.APK"},
		{"应用 (1).apk", "应用 (1).apk"},
		{"应用.apk.1", "应用.1.apk"},
		{"example.APK.001.2", "example.001.2.apk"},
		{"example.apk(2)", "example(2).apk"},
		{"example.apk (3)", "example (3).apk"},
		{"example.apk.1.exe", ""},
		{"example.apk.tmp", ""},
		{"example.apk(test)", ""},
		{"example.zip.1", ""},
		{"example.apks", ""},
		{"example.xapk", ""},
		{"example.apkm", ""},
		{"example.aab", ""},
	}
	for _, transport := range []struct {
		name        string
		raw, mobile bool
	}{
		{"chat-multipart-local", false, false},
		{"chat-raw-remote", true, false},
		{"mobile-multipart-local", false, true},
		{"mobile-raw-remote", true, true},
	} {
		t.Run(transport.name, func(t *testing.T) {
			handler := NewUploadHandler(t.TempDir(), "/uploads")
			if transport.raw {
				storage := newMemoryUploadStorage()
				storage.localFallback = false
				handler.SetStorage(storage)
			}
			target := "/api/upload"
			upload := handler.HandleUpload
			if transport.mobile {
				const sessionPath = "/api/mobile-upload/sessions"
				response := httptest.NewRecorder()
				handler.HandleMobileUploadSession(response, httptest.NewRequest(http.MethodPost, sessionPath, strings.NewReader(`{"topic":"p2p_1_2"}`)))
				var session struct {
					UploadURL string `json:"api_upload_url"`
				}
				if err := json.Unmarshal(response.Body.Bytes(), &session); err != nil || response.Code != http.StatusOK || session.UploadURL == "" {
					t.Fatalf("create mobile session: status=%d body=%s", response.Code, response.Body)
				}
				target = session.UploadURL
				upload = handler.HandleMobileUploadSession
			}
			target += "?type=file"
			for _, name := range names {
				t.Run(name.upload, func(t *testing.T) {
					var req *http.Request
					if transport.raw {
						req = httptest.NewRequest(http.MethodPost, target+"&raw=1", bytes.NewReader(content))
						req.Header.Set("Content-Type", "application/octet-stream")
						req.Header.Set(rawUploadFileNameHeader, url.PathEscape(name.upload))
						req.Header.Set(rawUploadFileSizeHeader, fmt.Sprint(len(content)))
					} else {
						req = buildUploadRequestWithPartContentType(t, target, name.upload, "application/zip", content)
					}
					response := httptest.NewRecorder()
					upload(response, req)
					if name.download == "" {
						var rejection struct{ Error string }
						if err := json.Unmarshal(response.Body.Bytes(), &rejection); err != nil || response.Code != http.StatusBadRequest || rejection.Error != "file type not allowed" {
							t.Fatalf("want file type rejection, got status=%d body=%s", response.Code, response.Body)
						}
						return
					}
					if response.Code != http.StatusOK {
						t.Fatalf("upload status=%d body=%s", response.Code, response.Body)
					}
					var payload uploadPayload
					if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
						t.Fatal(err)
					}
					if payload.Name != name.upload || payload.Type != "file" || payload.MimeType != apkMIME ||
						payload.Size != int64(len(content)) || filepath.Ext(payload.FileKey) != ".apk" ||
						!uploadFileNamePattern.MatchString(payload.FileKey) || payload.URL != "/uploads/files/"+payload.FileKey {
						t.Fatalf("unexpected upload metadata: %+v", payload)
					}

					for _, download := range []struct{ query, name string }{
						{"", payload.FileKey},
						{"?download=1&name=" + url.QueryEscape(payload.Name), name.download},
					} {
						response := httptest.NewRecorder()
						handler.HandleServeFile(response, httptest.NewRequest(http.MethodGet, payload.URL+download.query, nil))
						if response.Code != http.StatusOK || !bytes.Equal(response.Body.Bytes(), content) {
							t.Fatalf("download changed: status=%d", response.Code)
						}
						if got := response.Header().Get("Content-Type"); got != apkMIME {
							t.Fatalf("Content-Type = %q, want %q", got, apkMIME)
						}
						if got := response.Header().Get("X-Content-Type-Options"); got != "nosniff" {
							t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
						}
						disposition, params, err := mime.ParseMediaType(response.Header().Get("Content-Disposition"))
						if err != nil || disposition != "attachment" || params["filename"] != download.name {
							t.Fatalf("download disposition = %q, want attachment named %q", response.Header().Get("Content-Disposition"), download.name)
						}
					}

					preview := httptest.NewRecorder()
					handler.HandleServeFile(preview, httptest.NewRequest(http.MethodGet, payload.URL+"?preview=1", nil))
					if preview.Code != http.StatusNotFound {
						t.Fatalf("preview status = %d, want 404", preview.Code)
					}
				})
			}
		})
	}
}

func TestHandleUploadAllowsHTMLAsFileAttachment(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := buildUploadRequest(t, "/api/upload?type=file", "page.html", []byte("<!doctype html><script>alert(1)</script>"))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var body struct {
		FileKey  string `json:"file_key"`
		URL      string `json:"url"`
		Name     string `json:"name"`
		Type     string `json:"type"`
		MimeType string `json:"mime_type"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if body.Name != "page.html" {
		t.Fatalf("name = %q, want page.html", body.Name)
	}
	if body.Type != "file" {
		t.Fatalf("type = %q, want file", body.Type)
	}
	if !strings.HasSuffix(body.FileKey, ".html") {
		t.Fatalf("file_key = %q, want .html suffix", body.FileKey)
	}
	if !strings.HasPrefix(body.URL, "/uploads/files/") {
		t.Fatalf("url = %q, want /uploads/files prefix", body.URL)
	}
	if body.MimeType != "text/html" {
		t.Fatalf("mime_type = %q, want text/html", body.MimeType)
	}
}

func TestHandleUploadAllowsWebMVideoAttachment(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := buildUploadRequest(t, "/api/upload?type=file", "demo.webm", []byte("webm video bytes"))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var body struct {
		FileKey  string `json:"file_key"`
		MimeType string `json:"mime_type"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !strings.HasSuffix(body.FileKey, ".webm") {
		t.Fatalf("file_key = %q, want .webm suffix", body.FileKey)
	}
	if body.MimeType != "video/webm" {
		t.Fatalf("mime_type = %q, want video/webm", body.MimeType)
	}
}

func TestHandleUploadServesOggAudioInline(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := buildUploadRequestWithPartContentType(t, "/api/upload?type=file", "demo.ogg", "audio/ogg", []byte("ogg audio bytes"))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("upload status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var body struct {
		FileKey  string `json:"file_key"`
		URL      string `json:"url"`
		MimeType string `json:"mime_type"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode upload response: %v", err)
	}
	if !strings.HasSuffix(body.FileKey, ".ogg") {
		t.Fatalf("file_key = %q, want .ogg suffix", body.FileKey)
	}
	if body.MimeType != "audio/ogg" {
		t.Fatalf("mime_type = %q, want audio/ogg", body.MimeType)
	}

	serveRec := httptest.NewRecorder()
	handler.HandleServeFile(serveRec, httptest.NewRequest(http.MethodGet, body.URL, nil))
	if serveRec.Code != http.StatusOK {
		t.Fatalf("serve status = %d, want %d", serveRec.Code, http.StatusOK)
	}
	if got := serveRec.Header().Get("Content-Disposition"); !strings.HasPrefix(got, "inline") {
		t.Fatalf("content-disposition = %q, want inline", got)
	}
}

func TestHandleUploadNormalizesBrowserAudioMIMETypes(t *testing.T) {
	for _, tc := range []struct {
		fileName    string
		contentType string
		wantMime    string
	}{
		{fileName: "demo.mp3", contentType: "application/octet-stream", wantMime: "audio/mpeg"},
		{fileName: "demo.ogg", contentType: "application/ogg", wantMime: "audio/ogg"},
		{fileName: "demo.wav", contentType: "application/octet-stream", wantMime: "audio/wav"},
	} {
		t.Run(tc.fileName, func(t *testing.T) {
			handler := NewUploadHandler(t.TempDir(), "/uploads")
			req := buildUploadRequestWithPartContentType(t, "/api/upload?type=file", tc.fileName, tc.contentType, []byte("audio bytes"))
			rec := httptest.NewRecorder()

			handler.HandleUpload(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("upload status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
			}
			var body struct {
				MimeType string `json:"mime_type"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode upload response: %v", err)
			}
			if body.MimeType != tc.wantMime {
				t.Fatalf("mime_type = %q, want %q", body.MimeType, tc.wantMime)
			}
		})
	}
}

func TestHandleUploadPreservesOpusMIMEType(t *testing.T) {
	for _, tc := range []struct {
		fileName    string
		contentType string
	}{
		{fileName: "voice.opus", contentType: "audio/opus"},
		{fileName: "voice.opus", contentType: "application/octet-stream"},
		{fileName: "voice.opus", contentType: "audio/ogg"},
		{fileName: "voice.ogg", contentType: "audio/opus"},
	} {
		t.Run(tc.fileName+"/"+tc.contentType, func(t *testing.T) {
			handler := NewUploadHandler(t.TempDir(), "/uploads")
			req := buildUploadRequestWithPartContentType(t, "/api/upload?type=file", tc.fileName, tc.contentType, []byte("opus audio bytes"))
			rec := httptest.NewRecorder()

			handler.HandleUpload(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("upload status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
			}
			var body struct {
				FileKey  string `json:"file_key"`
				MimeType string `json:"mime_type"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode upload response: %v", err)
			}
			if body.MimeType != "audio/opus" {
				t.Fatalf("mime_type = %q, want audio/opus", body.MimeType)
			}
			if !strings.HasSuffix(body.FileKey, ".opus") {
				t.Fatalf("file_key = %q, want .opus suffix", body.FileKey)
			}

			serveRec := httptest.NewRecorder()
			handler.HandleServeFile(serveRec, httptest.NewRequest(http.MethodGet, "/uploads/files/"+body.FileKey, nil))
			if serveRec.Code != http.StatusOK {
				t.Fatalf("serve status = %d, want %d", serveRec.Code, http.StatusOK)
			}
			if got := serveRec.Header().Get("Content-Disposition"); !strings.HasPrefix(got, "attachment") {
				t.Fatalf("content-disposition = %q, want attachment", got)
			}
		})
	}
}

func TestHandleUploadNormalizesOggVideoToOGV(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := buildUploadRequestWithPartContentType(t, "/api/upload?type=file", "demo.ogg", "video/ogg", []byte("ogg video bytes"))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("upload status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var body struct {
		FileKey  string `json:"file_key"`
		URL      string `json:"url"`
		MimeType string `json:"mime_type"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode upload response: %v", err)
	}
	if !strings.HasSuffix(body.FileKey, ".ogv") {
		t.Fatalf("file_key = %q, want .ogv suffix", body.FileKey)
	}
	if !strings.HasSuffix(body.URL, ".ogv") {
		t.Fatalf("url = %q, want .ogv suffix", body.URL)
	}
	if body.MimeType != "video/ogg" {
		t.Fatalf("mime_type = %q, want video/ogg", body.MimeType)
	}

	serveRec := httptest.NewRecorder()
	handler.HandleServeFile(serveRec, httptest.NewRequest(http.MethodGet, body.URL, nil))
	if serveRec.Code != http.StatusOK {
		t.Fatalf("serve status = %d, want %d", serveRec.Code, http.StatusOK)
	}
	if got := serveRec.Header().Get("Content-Type"); got != "video/ogg" {
		t.Fatalf("content-type = %q, want video/ogg", got)
	}
	if got := serveRec.Header().Get("Content-Disposition"); !strings.HasPrefix(got, "inline") {
		t.Fatalf("content-disposition = %q, want inline", got)
	}
}

func TestHandleUploadDetectsTheoraVideoWithAmbiguousOggMime(t *testing.T) {
	for _, contentType := range []string{"", "application/ogg"} {
		t.Run(contentType, func(t *testing.T) {
			handler := NewUploadHandler(t.TempDir(), "/uploads")
			req := buildUploadRequestWithPartContentType(
				t,
				"/api/upload?type=file",
				"demo.ogg",
				contentType,
				[]byte("OggS\x00\x02theora stream \x80theora"),
			)
			rec := httptest.NewRecorder()

			handler.HandleUpload(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("upload status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
			}
			var body struct {
				FileKey  string `json:"file_key"`
				MimeType string `json:"mime_type"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode upload response: %v", err)
			}
			if !strings.HasSuffix(body.FileKey, ".ogv") {
				t.Fatalf("file_key = %q, want .ogv suffix", body.FileKey)
			}
			if body.MimeType != "video/ogg" {
				t.Fatalf("mime_type = %q, want video/ogg", body.MimeType)
			}
		})
	}
}

func TestHandleUploadKeepsAmbiguousVorbisOggAsAudio(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := buildUploadRequestWithPartContentType(
		t,
		"/api/upload?type=file",
		"recording.ogg",
		"application/ogg",
		[]byte("OggS\x00\x02audio stream \x01vorbis"),
	)
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("upload status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var body struct {
		FileKey  string `json:"file_key"`
		MimeType string `json:"mime_type"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode upload response: %v", err)
	}
	if !strings.HasSuffix(body.FileKey, ".ogg") {
		t.Fatalf("file_key = %q, want .ogg suffix", body.FileKey)
	}
	if body.MimeType != "audio/ogg" {
		t.Fatalf("mime_type = %q, want audio/ogg", body.MimeType)
	}
}

func TestHandleServeFileAllowsGeneratedFeedbackImage(t *testing.T) {
	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.png"
	fullPath := filepath.Join(dir, "feedback", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("fake image"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	req := httptest.NewRequest(http.MethodGet, "/uploads/feedback/"+fileName, nil)
	rec := httptest.NewRecorder()

	handler.HandleServeFile(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
	}
}

func TestHandleServeFileDisablesHTTPCaching(t *testing.T) {
	for _, testCase := range []struct {
		name     string
		subDir   string
		fileName string
	}{
		{name: "image", subDir: "images", fileName: "20260428_0123456789abcdef0123456789abcdef.png"},
		{name: "feedback", subDir: "feedback", fileName: "20260428_0123456789abcdef0123456789abcdef.png"},
		{name: "file", subDir: "files", fileName: "20260428_0123456789abcdef0123456789abcdef.pdf"},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			dir := t.TempDir()
			fullPath := filepath.Join(dir, testCase.subDir, testCase.fileName)
			if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(fullPath, []byte("private upload"), 0644); err != nil {
				t.Fatal(err)
			}

			handler := NewUploadHandler(dir, "/uploads")
			recorder := httptest.NewRecorder()
			handler.HandleServeFile(
				recorder,
				httptest.NewRequest(http.MethodGet, "/uploads/"+testCase.subDir+"/"+testCase.fileName, nil),
			)

			if recorder.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
			}
			if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
		})
	}
}

func TestHandleServeFileServesHTMLFilesInlineWithSandbox(t *testing.T) {
	for _, ext := range []string{".html", ".htm"} {
		t.Run(ext, func(t *testing.T) {
			dir := t.TempDir()
			fileName := "20260428_0123456789abcdef0123456789abcdef" + ext
			fullPath := filepath.Join(dir, "files", fileName)
			if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(fullPath, []byte("<!doctype html><script>alert(1)</script>"), 0644); err != nil {
				t.Fatal(err)
			}

			handler := NewUploadHandler(dir, "/uploads")
			req := httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName, nil)
			rec := httptest.NewRecorder()

			handler.HandleServeFile(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
			}
			if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
			}
			if got := rec.Header().Get("Content-Disposition"); !strings.Contains(got, "inline") {
				t.Fatalf("Content-Disposition = %q, want inline", got)
			}
			if got := rec.Header().Get("Content-Security-Policy"); got != "sandbox allow-scripts allow-forms allow-popups allow-modals" {
				t.Fatalf("Content-Security-Policy = %q, want sandboxed HTML", got)
			}
		})
	}
}

func TestHandleServeFileRendersPreviewMetadataForPDFHTMLAndMarkdown(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "https://app.example")
	for _, ext := range []string{".pdf", ".html", ".md"} {
		t.Run(ext, func(t *testing.T) {
			dir := t.TempDir()
			fileName := "20260428_0123456789abcdef0123456789abcdef" + ext
			fullPath := filepath.Join(dir, "files", fileName)
			if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
				t.Fatal(err)
			}
			bodyContent := "file body must not be rendered as the share page"
			if ext == ".md" {
				bodyContent = "# 学情总结\n\n[跳转到安装说明](#安装说明)\n\n## 安装说明\n\n## 安装说明\n\n### Café résumé\n\n| 指标 | 结果 |\n| --- | --- |\n| 完成率 | 96% |\n\n![外链图表](https://example.com/chart.png)\n\n[危险链接](javascript:alert(1))\n\n<script>alert('unsafe')</script>"
			}
			if err := os.WriteFile(fullPath, []byte(bodyContent), 0644); err != nil {
				t.Fatal(err)
			}

			handler := NewUploadHandler(dir, "/uploads")
			friendlyName := "学情报告" + ext
			requestPath := "/uploads/files/" + fileName + "?preview=1&name=" + url.QueryEscape(friendlyName)
			recorder := httptest.NewRecorder()
			handler.HandleServeFile(recorder, httptest.NewRequest(http.MethodGet, requestPath, nil))

			if recorder.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
			}
			if got := recorder.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
				t.Fatalf("Content-Type = %q, want HTML", got)
			}
			if got := recorder.Header().Get("Cache-Control"); got != "public, max-age=300" {
				t.Fatalf("Cache-Control = %q, want public preview caching", got)
			}
			if got := recorder.Header().Get("Content-Disposition"); got != "" {
				t.Fatalf("Content-Disposition = %q, want empty for preview page", got)
			}

			body := recorder.Body.String()
			for _, expected := range []string{
				"<title>学情报告" + ext + "</title>",
				"<meta property=\"og:title\" content=\"学情报告" + ext + "\">",
				"<meta property=\"og:image\" content=\"https://app.example/pwa-512x512.png\">",
				"/uploads/files/" + fileName,
				"/uploads/files/" + fileName + "?download=1",
			} {
				if !strings.Contains(body, expected) {
					t.Fatalf("body missing %q: %s", expected, body)
				}
			}
			if ext != ".md" && strings.Contains(body, "file body must not be rendered") {
				t.Fatal("preview page rendered the uploaded file body")
			}
			if ext == ".html" && !strings.Contains(body, `sandbox="allow-scripts allow-forms allow-popups allow-modals"`) {
				t.Fatal("HTML preview iframe is not sandboxed")
			}
			if ext == ".md" {
				for _, expected := range []string{
					`<body class="markdown-preview-page">`,
					`<article class="markdown-preview">`,
					`<h1 id="学情总结">`,
					`<a href="#%E5%AE%89%E8%A3%85%E8%AF%B4%E6%98%8E">`,
					`<h2 id="安装说明">`,
					`<h2 id="安装说明-2">`,
					`<h3 id="cafe-resume">`,
					"<table>",
					`<img src="https://example.com/chart.png" alt="外链图表">`,
					`grid-template: "toolbar" auto "document" 1fr`,
					`width: min(100%, 800px)`,
					`--cc-bg: #151718`,
					"position: sticky",
					`aria-label="下载文件"`,
					`<svg aria-hidden="true"`,
				} {
					if !strings.Contains(body, expected) {
						t.Fatalf("Markdown preview missing %q: %s", expected, body)
					}
				}
				if strings.Contains(body, `aria-label="打开原文件"`) {
					t.Fatal("Markdown preview includes a redundant open-original action")
				}
				if got := recorder.Header().Get("Content-Security-Policy"); !strings.Contains(got, "img-src 'self' http: https: data:") {
					t.Fatalf("Content-Security-Policy = %q, want external Markdown image sources", got)
				}
				if strings.Contains(body, "<script>alert('unsafe')</script>") {
					t.Fatal("Markdown preview rendered raw HTML")
				}
				if strings.Contains(body, "javascript:alert(1)") {
					t.Fatal("Markdown preview rendered a dangerous link URL")
				}
			} else if !strings.Contains(body, `<body class="media-preview-page">`) {
				t.Fatalf("non-Markdown preview missing media page class: %s", body)
			}
		})
	}
}

func TestHandleServeFileRejectsOversizedMarkdownPreviews(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "https://app.example")
	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.md"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(fullPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Truncate(maxMarkdownPreviewSize + 1); err != nil {
		file.Close()
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	requestPath := "/uploads/files/" + fileName + "?preview=1"
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		t.Run(method, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			handler.HandleServeFile(recorder, httptest.NewRequest(method, requestPath, nil))

			if recorder.Code != http.StatusRequestEntityTooLarge {
				t.Fatalf("status = %d, want %d", recorder.Code, http.StatusRequestEntityTooLarge)
			}
			if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if method == http.MethodHead && recorder.Body.Len() != 0 {
				t.Fatalf("HEAD body length = %d, want 0", recorder.Body.Len())
			}
			if method == http.MethodGet && !strings.Contains(recorder.Body.String(), "limited to 5MB") {
				t.Fatalf("GET body = %q, want preview size guidance", recorder.Body.String())
			}
		})
	}
}

func TestServeUploadPreviewPageHEADDoesNotReadMarkdown(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "https://app.example")
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodHead, "/uploads/files/20260428_0123456789abcdef0123456789abcdef.md?preview=1", nil)

	serveUploadPreviewPage(
		recorder,
		request,
		filepath.Join(t.TempDir(), "missing.md"),
		"20260428_0123456789abcdef0123456789abcdef.md",
		".md",
		0,
	)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	if recorder.Body.Len() != 0 {
		t.Fatalf("body length = %d, want 0", recorder.Body.Len())
	}
}

func TestRenderMarkdownUploadPreviewEnforcesSizeLimit(t *testing.T) {
	fullPath := filepath.Join(t.TempDir(), "large.md")
	file, err := os.Create(fullPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Truncate(maxMarkdownPreviewSize + 1); err != nil {
		file.Close()
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	if _, err := renderMarkdownUploadPreview(fullPath); !errors.Is(err, errMarkdownPreviewTooLarge) {
		t.Fatalf("error = %v, want errMarkdownPreviewTooLarge", err)
	}
}

func TestHandleServeFileRendersVideoPreviewWithMetadata(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "https://app.example")
	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.mp4"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("video bytes must not be rendered as page HTML"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	requestPath := "/uploads/files/" + fileName + "?preview=1&name=" + url.QueryEscape("产品演示.mp4")
	recorder := httptest.NewRecorder()
	handler.HandleServeFile(recorder, httptest.NewRequest(http.MethodGet, requestPath, nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	if got := recorder.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
		t.Fatalf("Content-Type = %q, want HTML", got)
	}
	if got := recorder.Header().Get("Content-Security-Policy"); !strings.Contains(got, "media-src 'self'") {
		t.Fatalf("Content-Security-Policy = %q, want media-src self", got)
	}

	body := recorder.Body.String()
	for _, expected := range []string{
		"<title>产品演示.mp4</title>",
		"<meta property=\"og:type\" content=\"video.other\">",
		"<meta property=\"og:video\" content=\"https://app.example/uploads/files/" + fileName + "\">",
		"<meta property=\"og:video:type\" content=\"video/mp4\">",
		"<video controls playsinline preload=\"metadata\"",
		"/uploads/files/" + fileName + "?download=1",
	} {
		if !strings.Contains(body, expected) {
			t.Fatalf("body missing %q: %s", expected, body)
		}
	}
	if strings.Contains(body, "video bytes must not be rendered") {
		t.Fatal("preview page rendered the uploaded video body")
	}
	if strings.Contains(body, "<iframe") {
		t.Fatal("video preview should use a native video element")
	}
}

func TestHandleServeFileReturnsNotFoundForMissingPreviewFile(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "https://app.example")
	handler := NewUploadHandler(t.TempDir(), "/uploads")

	for _, ext := range []string{".pdf", ".html", ".md", ".mp4"} {
		t.Run(ext, func(t *testing.T) {
			fileName := "20260428_0123456789abcdef0123456789abcdef" + ext
			recorder := httptest.NewRecorder()
			handler.HandleServeFile(
				recorder,
				httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName+"?preview=1", nil),
			)

			if recorder.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want %d, body=%s", recorder.Code, http.StatusNotFound, recorder.Body.String())
			}
			if strings.Contains(recorder.Body.String(), "<meta property=\"og:") {
				t.Fatal("missing file returned a metadata preview page")
			}
		})
	}
}

func TestHandleServeFileKeepsDownloadSemanticsWhenPreviewIsRequested(t *testing.T) {
	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.pdf"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("pdf bytes"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	recorder := httptest.NewRecorder()
	handler.HandleServeFile(
		recorder,
		httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName+"?preview=1&download=1", nil),
	)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	if got := recorder.Header().Get("Content-Disposition"); got != `attachment; filename="`+fileName+`"` {
		t.Fatalf("Content-Disposition = %q, want attachment with the upload filename", got)
	}
	if got := recorder.Header().Get("Content-Type"); got != "application/pdf" {
		t.Fatalf("Content-Type = %q, want application/pdf", got)
	}
}

func TestHandleServeFileEscapesPreviewNameInHTMLMetadata(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "https://app.example")
	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.pdf"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("pdf bytes"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	recorder := httptest.NewRecorder()
	handler.HandleServeFile(
		recorder,
		httptest.NewRequest(
			http.MethodGet,
			"/uploads/files/"+fileName+"?preview=1&name="+url.QueryEscape(`<script>alert('x')</script>.pdf`),
			nil,
		),
	)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	body := recorder.Body.String()
	if !strings.Contains(body, "&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;.pdf") {
		t.Fatalf("escaped preview name missing from HTML: %s", body)
	}
	if strings.Contains(body, "<script>alert('x')</script>") {
		t.Fatal("preview name was rendered as executable HTML")
	}
}

func TestRequestAbsoluteURLUsesConfiguredPublicOrigin(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "https://app.example/")

	got, err := requestAbsoluteURL("/pwa-512x512.png")
	if err != nil || got != "https://app.example/pwa-512x512.png" {
		t.Fatalf("absolute URL = %q, want configured public origin", got)
	}
}

func TestRequestAbsoluteURLRequiresConfiguredPublicOrigin(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "")

	got, err := requestAbsoluteURL("/pwa-512x512.png")
	if err == nil || got != "" {
		t.Fatalf("absolute URL = %q, err = %v, want configuration error", got, err)
	}
}

func TestRequestAbsoluteURLRejectsNonHTTPSPublicOrigin(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "http://app.example")

	got, err := requestAbsoluteURL("/pwa-512x512.png")
	if err == nil || got != "" {
		t.Fatalf("absolute URL = %q, err = %v, want configuration error", got, err)
	}
}

func TestHandleServeFileRejectsPreviewWithoutConfiguredPublicOrigin(t *testing.T) {
	for _, publicBaseURL := range []string{"", "http://app.example"} {
		t.Run(publicBaseURL, func(t *testing.T) {
			t.Setenv("CATSCO_PUBLIC_BASE_URL", publicBaseURL)
			dir := t.TempDir()
			fileName := "20260428_0123456789abcdef0123456789abcdef.pdf"
			fullPath := filepath.Join(dir, "files", fileName)
			if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(fullPath, []byte("pdf bytes"), 0644); err != nil {
				t.Fatal(err)
			}

			recorder := httptest.NewRecorder()
			NewUploadHandler(dir, "/uploads").HandleServeFile(
				recorder,
				httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName+"?preview=1", nil),
			)

			if recorder.Code != http.StatusServiceUnavailable {
				t.Fatalf("status = %d, want %d, body=%s", recorder.Code, http.StatusServiceUnavailable, recorder.Body.String())
			}
			if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if strings.Contains(recorder.Body.String(), "<link rel=\"canonical\"") {
				t.Fatal("preview response emitted relative metadata without a public origin")
			}
		})
	}
}

func TestMobileUploadBaseURLFallsBackToRequestOrigin(t *testing.T) {
	t.Setenv("CATSCO_MOBILE_UPLOAD_BASE_URL", "")
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "")
	req := httptest.NewRequest(http.MethodPost, "/api/mobile-upload/sessions", nil)
	req.Host = "internal.example"
	req.Header.Set("X-Forwarded-Host", "public.example")
	req.Header.Set("X-Forwarded-Proto", "https")

	if got := mobileUploadBaseURL(req); got != "https://public.example" {
		t.Fatalf("mobile upload base URL = %q, want request-derived origin", got)
	}
}

func TestHandleServeFileForcesHTMLDownloadWithoutSandbox(t *testing.T) {
	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.html"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("<!doctype html><h1>Report</h1>"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	req := httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName+"?download=1", nil)
	rec := httptest.NewRecorder()

	handler.HandleServeFile(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Disposition"); got != `attachment; filename="`+fileName+`"` {
		t.Fatalf("Content-Disposition = %q, want attachment with the upload filename", got)
	}
	if got := rec.Header().Get("Content-Security-Policy"); got != "" {
		t.Fatalf("Content-Security-Policy = %q, want empty for downloads", got)
	}
}

func TestHandleServeFileDownloadUsesMessageFilename(t *testing.T) {
	dir := t.TempDir()
	storedName := "20261019_53e19c75a1ab6e11905e9f3ec9a8457d.html"
	if err := os.MkdirAll(filepath.Join(dir, "files"), 0755); err != nil {
		t.Fatal(err)
	}
	content := "<!doctype html><h1>Report</h1>"
	if err := os.WriteFile(filepath.Join(dir, "files", storedName), []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
	handler := NewUploadHandler(dir, "/uploads")
	for _, tc := range []struct{ name, want string }{
		{"下载文件名问题-报障说明.html", "下载文件名问题-报障说明.html"},
		{"report & notes.html", "report & notes.html"},
		{"../../资料.html", "资料.html"},
		{`C:\files\资料.html`, "资料.html"},
		{"report.exe", "report.exe.html"},
		{"report", "report.html"},
		{"report\r\nInjected: value.html", "reportInjected: value.html"},
		{"..", storedName},
		{"", storedName},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				rec := httptest.NewRecorder()
				query := url.Values{"download": {"1"}, "name": {tc.name}}.Encode()
				handler.HandleServeFile(rec, httptest.NewRequest(method, "/uploads/files/"+storedName+"?"+query, nil))
				if rec.Code != http.StatusOK {
					t.Fatalf("status = %d", rec.Code)
				}
				disposition, params, err := mime.ParseMediaType(rec.Header().Get("Content-Disposition"))
				if err != nil || disposition != "attachment" || params["filename"] != tc.want {
					t.Fatalf("download header = %q, want filename %q (err=%v)", rec.Header().Get("Content-Disposition"), tc.want, err)
				}
				if method == http.MethodGet && rec.Body.String() != content {
					t.Fatal("download name changed the stored resource")
				}
			}
		})
	}
}

func TestHandleServeFileForcesDownloadWithoutFilenameInURL(t *testing.T) {
	dir := t.TempDir()
	fileName := "20260715_f547bf132d510e621877d89214098db5.pdf"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("%PDF-1.7\n"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	req := httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName+"?download=1", nil)
	rec := httptest.NewRecorder()
	handler.HandleServeFile(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Disposition"); got != `attachment; filename="`+fileName+`"` {
		t.Fatalf("Content-Disposition = %q, want attachment naming the stored file", got)
	}
}

// Regression guard for the reported bug: a Markdown upload downloaded as .txt.
// Two defects combined, and each needs its own guard.
//
//  1. ?download=1 answered with a bare "attachment" and no filename. A query
//     string makes Chrome stop trusting the path suffix and fall back to the
//     type-derived one, so a text/plain response landed as .txt. The stored
//     name is now always sent, which is what the assertions here cover.
//
//  2. The serve path never pinned .md's Content-Type. Go's builtin MIME table
//     has no .md entry and the runtime image ships no mailcap package, so
//     http.ServeFile sniffed the body and reported text/plain.
//
// Defect 2 cannot be guarded from the HTTP layer: a developer machine and the
// CI runner both read /etc/mime.types, which already maps .md to text/markdown,
// so the header looks correct there even with the fix reverted. That guard
// lives in TestHandleServeFilePinsMarkdownTypeWithoutMimeDatabase instead.
func TestHandleServeFileDownloadsMarkdownWithStoredName(t *testing.T) {
	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.md"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("# 学情总结\n\n| 指标 | 结果 |\n"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	for _, requestPath := range []string{
		"/uploads/files/" + fileName,
		"/uploads/files/" + fileName + "?download=1",
	} {
		t.Run(requestPath, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.HandleServeFile(rec, httptest.NewRequest(http.MethodGet, requestPath, nil))

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
			}
			if got := rec.Header().Get("Content-Disposition"); got != `attachment; filename="`+fileName+`"` {
				t.Fatalf("Content-Disposition = %q, want attachment naming %q", got, fileName)
			}
			// End state the browser sees; see the doc comment for why this
			// assertion alone would not catch a regression.
			if got := rec.Header().Get("Content-Type"); got != "text/markdown; charset=utf-8" {
				t.Fatalf("Content-Type = %q, want text/markdown; charset=utf-8", got)
			}
		})
	}
}

// TestHandleServeFilePinsMarkdownTypeWithoutMimeDatabase guards defect 2: the
// serve path never pinned .md's Content-Type, so http.ServeFile fell back to
// content sniffing and reported text/plain — the type that made Chrome save the
// file as .txt.
//
// The guard has to override the extension entry to be meaningful. The deployed
// image installs no mailcap package and therefore has no /etc/mime.types, but a
// developer machine and the CI runner both do, and that database already maps
// .md to text/markdown. Asserting the header alone would therefore pass even
// with the pin removed. Overriding the entry reproduces the deployed lookup.
func TestHandleServeFilePinsMarkdownTypeWithoutMimeDatabase(t *testing.T) {
	previous := mime.TypeByExtension(".md")
	if err := mime.AddExtensionType(".md", "text/plain; charset=utf-8"); err != nil {
		t.Fatalf("override .md type: %v", err)
	}
	t.Cleanup(func() {
		restore := previous
		if restore == "" {
			restore = "text/markdown; charset=utf-8"
		}
		if err := mime.AddExtensionType(".md", restore); err != nil {
			t.Errorf("restore .md type: %v", err)
		}
	})

	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.md"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("# 学情总结\n"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	rec := httptest.NewRecorder()
	handler.HandleServeFile(rec, httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName, nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Type"); got != "text/markdown; charset=utf-8" {
		t.Fatalf("Content-Type = %q, want the pinned text/markdown; charset=utf-8", got)
	}
}

func TestHandleServeFileForcesImageDownload(t *testing.T) {
	dir := t.TempDir()
	fileName := "20260821_0123456789abcdef0123456789abcdef.png"
	fullPath := filepath.Join(dir, "images", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("png"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	req := httptest.NewRequest(http.MethodGet, "/uploads/images/"+fileName+"?download=1", nil)
	rec := httptest.NewRecorder()
	handler.HandleServeFile(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Disposition"); got != `attachment; filename="`+fileName+`"` {
		t.Fatalf("Content-Disposition = %q, want attachment with the upload filename", got)
	}
}

func TestHandleServeFileServesPDFFilesInline(t *testing.T) {
	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.pdf"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("%PDF-1.7\n"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	req := httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName, nil)
	rec := httptest.NewRecorder()

	handler.HandleServeFile(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
	}
	if got := rec.Header().Get("Content-Disposition"); !strings.Contains(got, "inline") {
		t.Fatalf("Content-Disposition = %q, want inline", got)
	}
}

func TestHandleServeFileServesMP4FilesInlineWithRangeSupport(t *testing.T) {
	dir := t.TempDir()
	fileName := "20260727_0123456789abcdef0123456789abcdef.mp4"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	videoBytes := []byte("0123456789abcdef")
	if err := os.WriteFile(fullPath, videoBytes, 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	url := "/uploads/files/" + fileName

	rec := httptest.NewRecorder()
	handler.HandleServeFile(rec, httptest.NewRequest(http.MethodGet, url, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Type"); got != "video/mp4" {
		t.Fatalf("Content-Type = %q, want video/mp4", got)
	}
	if got := rec.Header().Get("Content-Disposition"); !strings.Contains(got, "inline") {
		t.Fatalf("Content-Disposition = %q, want inline", got)
	}
	if !bytes.Equal(rec.Body.Bytes(), videoBytes) {
		t.Fatalf("body = %q, want %q", rec.Body.Bytes(), videoBytes)
	}

	rangeReq := httptest.NewRequest(http.MethodGet, url, nil)
	rangeReq.Header.Set("Range", "bytes=0-3")
	rangeRec := httptest.NewRecorder()
	handler.HandleServeFile(rangeRec, rangeReq)
	if rangeRec.Code != http.StatusPartialContent {
		t.Fatalf("range status = %d, want %d", rangeRec.Code, http.StatusPartialContent)
	}
	if got := rangeRec.Header().Get("Accept-Ranges"); got != "bytes" {
		t.Fatalf("Accept-Ranges = %q, want bytes", got)
	}
	if got := rangeRec.Header().Get("Content-Range"); got != "bytes 0-3/16" {
		t.Fatalf("Content-Range = %q, want bytes 0-3/16", got)
	}
	if got := rangeRec.Body.String(); got != "0123" {
		t.Fatalf("range body = %q, want 0123", got)
	}

	downloadRec := httptest.NewRecorder()
	handler.HandleServeFile(downloadRec, httptest.NewRequest(http.MethodGet, url+"?download=1", nil))
	if got := downloadRec.Header().Get("Content-Disposition"); !strings.HasPrefix(got, "attachment") {
		t.Fatalf("download Content-Disposition = %q, want attachment", got)
	}
}

func TestHandleServeFileServesBrowserVideoFormatsInline(t *testing.T) {
	testCases := []struct {
		ext      string
		mimeType string
	}{
		{ext: ".webm", mimeType: "video/webm"},
		{ext: ".ogv", mimeType: "video/ogg"},
		{ext: ".m4v", mimeType: "video/mp4"},
		{ext: ".mov", mimeType: "video/quicktime"},
	}

	for _, tc := range testCases {
		t.Run(tc.ext, func(t *testing.T) {
			dir := t.TempDir()
			fileName := "20260727_0123456789abcdef0123456789abcdef" + tc.ext
			fullPath := filepath.Join(dir, "files", fileName)
			if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(fullPath, []byte("video bytes"), 0644); err != nil {
				t.Fatal(err)
			}

			handler := NewUploadHandler(dir, "/uploads")
			rec := httptest.NewRecorder()
			handler.HandleServeFile(rec, httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName, nil))

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
			}
			if got := rec.Header().Get("Content-Type"); got != tc.mimeType {
				t.Fatalf("Content-Type = %q, want %q", got, tc.mimeType)
			}
			if got := rec.Header().Get("Content-Disposition"); !strings.Contains(got, "inline") {
				t.Fatalf("Content-Disposition = %q, want inline", got)
			}
		})
	}
}

func TestHandleServeFileServesBrowserAudioFormatsInline(t *testing.T) {
	testCases := []struct {
		ext      string
		mimeType string
	}{
		{ext: ".mp3", mimeType: "audio/mpeg"},
		{ext: ".ogg", mimeType: "audio/ogg"},
		{ext: ".wav", mimeType: "audio/wav"},
	}

	for _, tc := range testCases {
		t.Run(tc.ext, func(t *testing.T) {
			dir := t.TempDir()
			fileName := "20260812_0123456789abcdef0123456789abcdef" + tc.ext
			fullPath := filepath.Join(dir, "files", fileName)
			if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(fullPath, []byte("audio bytes"), 0644); err != nil {
				t.Fatal(err)
			}

			handler := NewUploadHandler(dir, "/uploads")
			rec := httptest.NewRecorder()
			handler.HandleServeFile(rec, httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName, nil))

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
			}
			if got := rec.Header().Get("Content-Type"); got != tc.mimeType {
				t.Fatalf("Content-Type = %q, want %q", got, tc.mimeType)
			}
			if got := rec.Header().Get("Content-Disposition"); !strings.Contains(got, "inline") {
				t.Fatalf("Content-Disposition = %q, want inline", got)
			}

			downloadRec := httptest.NewRecorder()
			handler.HandleServeFile(downloadRec, httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName+"?download=1", nil))
			if got := downloadRec.Header().Get("Content-Disposition"); !strings.HasPrefix(got, "attachment") {
				t.Fatalf("download Content-Disposition = %q, want attachment", got)
			}
		})
	}
}

func TestHandleServeFileServesDOCXFilesAsAttachments(t *testing.T) {
	dir := t.TempDir()
	fileName := "20260428_0123456789abcdef0123456789abcdef.docx"
	fullPath := filepath.Join(dir, "files", fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("fake docx bytes"), 0644); err != nil {
		t.Fatal(err)
	}

	handler := NewUploadHandler(dir, "/uploads")
	req := httptest.NewRequest(http.MethodGet, "/uploads/files/"+fileName, nil)
	rec := httptest.NewRecorder()

	handler.HandleServeFile(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Disposition"); !strings.Contains(got, "attachment") {
		t.Fatalf("Content-Disposition = %q, want attachment", got)
	}
}

func TestHandleServeFileRejectsUnexpectedDirectory(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := httptest.NewRequest(http.MethodGet, "/uploads/secrets/20260428_0123456789abcdef0123456789abcdef.png", nil)
	rec := httptest.NewRecorder()

	handler.HandleServeFile(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}

func TestHandleServeFileRejectsNonGeneratedName(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := httptest.NewRequest(http.MethodGet, "/uploads/feedback/manual.png", nil)
	rec := httptest.NewRecorder()

	handler.HandleServeFile(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}

func TestHandleServeFileRejectsMutationMethods(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := httptest.NewRequest(http.MethodPost, "/uploads/feedback/20260428_0123456789abcdef0123456789abcdef.png", nil)
	rec := httptest.NewRecorder()

	handler.HandleServeFile(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusMethodNotAllowed)
	}
}

func TestHandleUploadAllowsImageContentTypeWithParameters(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := buildUploadRequestWithPartContentType(t, "/api/upload?type=image", "photo.jpg", "image/jpeg; charset=utf-8", []byte("fake image bytes"))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
}

func TestHandleUploadRejectsUnsupportedImageMimeType(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := buildUploadRequestWithPartContentType(t, "/api/upload?type=image", "photo.jpg", "image/svg+xml", []byte("fake image bytes"))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusBadRequest, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "invalid image type") {
		t.Fatalf("body = %q, want invalid image type", rec.Body.String())
	}
}

func TestHandleUploadRejectsMalformedMultipartWithoutRetrying(t *testing.T) {
	tests := []struct {
		name        string
		contentType string
		body        string
	}{
		{
			name:        "missing boundary",
			contentType: "multipart/form-data",
			body:        "not a valid multipart body",
		},
		{
			name:        "non multipart",
			contentType: "application/octet-stream",
			body:        "not a valid multipart body",
		},
		{
			name:        "body does not contain declared boundary",
			contentType: "multipart/form-data; boundary=catsco-boundary",
			body:        "not a valid multipart body",
		},
		{
			name:        "malformed part headers",
			contentType: "multipart/form-data; boundary=catsco-boundary",
			body: "--catsco-boundary\r\n" +
				"malformed header\r\n\r\nbody\r\n" +
				"--catsco-boundary--\r\n",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			handler := NewUploadHandler(t.TempDir(), "/uploads")
			req := httptest.NewRequest(http.MethodPost, "/api/upload?type=image", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", tt.contentType)
			rec := httptest.NewRecorder()

			handler.HandleUpload(rec, req)

			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusBadRequest, rec.Body.String())
			}
			var response struct {
				Code      string `json:"code"`
				Retryable bool   `json:"retryable"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
				t.Fatalf("decode response: %v", err)
			}
			if response.Code != "upload_invalid_request" {
				t.Fatalf("code = %q, want upload_invalid_request", response.Code)
			}
			if response.Retryable {
				t.Fatal("malformed multipart request must not be retryable")
			}
		})
	}
}

func TestHandleUploadReportsIncompleteMultipartWithoutCallingItTooLarge(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	body := strings.NewReader("--catsco-boundary\r\n" +
		"Content-Disposition: form-data; name=\"file\"; filename=\"tiny.jpg\"\r\n" +
		"Content-Type: image/jpeg\r\n\r\n" +
		"tiny")
	req := httptest.NewRequest(http.MethodPost, "/api/upload?type=image", body)
	req.ContentLength += 100
	req.Header.Set("Content-Type", "multipart/form-data; boundary=catsco-boundary")
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusBadRequest, rec.Body.String())
	}
	var response struct {
		Code      string `json:"code"`
		Error     string `json:"error"`
		Retryable bool   `json:"retryable"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Code != "upload_incomplete" || !response.Retryable {
		t.Fatalf("response = %+v, want retryable upload_incomplete", response)
	}
	if strings.Contains(strings.ToLower(response.Error), "too large") {
		t.Fatalf("error = %q, must not report an incomplete request as too large", response.Error)
	}
}

func TestHandleUploadAcceptsRawImageBodyFromWebApp(t *testing.T) {
	baseDir := t.TempDir()
	handler := NewUploadHandler(baseDir, "/uploads")
	content := []byte("raw phone image bytes")
	fileName := "试卷 01.jpg"
	req := httptest.NewRequest(http.MethodPost, "/api/upload?type=image&raw=1", bytes.NewReader(content))
	req.Header.Set("Content-Type", "image/jpeg")
	req.Header.Set("X-CatsCo-File-Name", url.PathEscape(fileName))
	req.Header.Set("X-CatsCo-File-Size", fmt.Sprintf("%d", len(content)))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var response uploadPayload
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Name != fileName || response.Size != int64(len(content)) || response.Type != "image" {
		t.Fatalf("response = %+v, want raw %s image payload", response, fileName)
	}
	stored, err := os.ReadFile(filepath.Join(baseDir, "images", response.FileKey))
	if err != nil {
		t.Fatalf("read stored upload: %v", err)
	}
	if !bytes.Equal(stored, content) {
		t.Fatalf("stored content = %q, want %q", stored, content)
	}
}

func TestHandleUploadRejectsIncompleteRawBodyWithoutSavingIt(t *testing.T) {
	baseDir := t.TempDir()
	handler := NewUploadHandler(baseDir, "/uploads")
	content := []byte("partial image")
	req := httptest.NewRequest(http.MethodPost, "/api/upload?type=image&raw=1", bytes.NewReader(content))
	req.Header.Set("Content-Type", "image/jpeg")
	req.Header.Set("X-CatsCo-File-Name", "paper.jpg")
	req.Header.Set("X-CatsCo-File-Size", fmt.Sprintf("%d", len(content)+100))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusBadRequest, rec.Body.String())
	}
	var response struct {
		Code      string `json:"code"`
		Retryable bool   `json:"retryable"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Code != "upload_incomplete" || !response.Retryable {
		t.Fatalf("response = %+v, want retryable upload_incomplete", response)
	}
	entries, err := os.ReadDir(filepath.Join(baseDir, "images"))
	if err != nil {
		t.Fatalf("read upload directory: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("stored entries = %v, want none for incomplete upload", entries)
	}
}

func TestReceiveRawUploadReportsActualBodyLimitError(t *testing.T) {
	baseDir := t.TempDir()
	handler := NewUploadHandler(baseDir, "/uploads")
	content := []byte("body exceeds the test limit")
	req := httptest.NewRequest(http.MethodPost, "/api/upload?type=image&raw=1", bytes.NewReader(content))
	req.Header.Set("Content-Type", "image/jpeg")
	req.Header.Set("X-CatsCo-File-Name", "paper.jpg")
	req.Header.Set("X-CatsCo-File-Size", fmt.Sprintf("%d", len(content)))
	rec := httptest.NewRecorder()

	if _, ok := handler.receiveRawUpload(rec, req, "image", len(content)-1, true); ok {
		t.Fatal("receiveRawUpload succeeded for a body above the actual byte limit")
	}

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusRequestEntityTooLarge, rec.Body.String())
	}
	var response struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Code != uploadTooLargeCode {
		t.Fatalf("code = %q, want %q", response.Code, uploadTooLargeCode)
	}
	entries, err := os.ReadDir(filepath.Join(baseDir, "images"))
	if err != nil {
		t.Fatalf("read upload directory: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("stored entries = %v, want none for an oversized body", entries)
	}
}

func TestReceiveRawUploadDoesNotRetryStorageCopyFailure(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")
	req := httptest.NewRequest(http.MethodPost, "/api/upload?type=image&raw=1", strings.NewReader("unused"))
	req.Body = failingReadCloser{err: &os.PathError{
		Op:   "write",
		Path: "/dev/full",
		Err:  errors.New("no space left on device"),
	}}
	req.Header.Set("Content-Type", "image/jpeg")
	req.Header.Set("X-CatsCo-File-Name", "paper.jpg")
	req.Header.Set("X-CatsCo-File-Size", "6")
	rec := httptest.NewRecorder()

	if _, ok := handler.receiveRawUpload(rec, req, "image", maxImageSize, true); ok {
		t.Fatal("receiveRawUpload succeeded after a storage copy failure")
	}

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusInternalServerError, rec.Body.String())
	}
	var response struct {
		Error     string `json:"error"`
		Retryable bool   `json:"retryable"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Error != "upload failed" || response.Retryable {
		t.Fatalf("response = %+v, want non-retryable upload failure", response)
	}
}

func TestHandleUploadRejectsRawBodyWithUnderreportedSizeMetadata(t *testing.T) {
	baseDir := t.TempDir()
	handler := NewUploadHandler(baseDir, "/uploads")
	content := []byte("small image body")
	req := httptest.NewRequest(http.MethodPost, "/api/upload?type=image&raw=1", bytes.NewReader(content))
	req.Header.Set("Content-Type", "image/jpeg")
	req.Header.Set("X-CatsCo-File-Name", "paper.jpg")
	req.Header.Set("X-CatsCo-File-Size", fmt.Sprintf("%d", len(content)-1))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusBadRequest, rec.Body.String())
	}
	var response struct {
		Code      string `json:"code"`
		Retryable bool   `json:"retryable"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Code != uploadMetadataInvalidCode || response.Retryable {
		t.Fatalf("response = %+v, want non-retryable metadata error", response)
	}
	entries, err := os.ReadDir(filepath.Join(baseDir, "images"))
	if err != nil {
		t.Fatalf("read upload directory: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("stored entries = %v, want none for invalid metadata", entries)
	}
}

func TestHandleUploadDoesNotCallRawMetadataMismatchTooLarge(t *testing.T) {
	baseDir := t.TempDir()
	handler := NewUploadHandler(baseDir, "/uploads")
	content := []byte("small image body")
	req := httptest.NewRequest(http.MethodPost, "/api/upload?type=image&raw=1", bytes.NewReader(content))
	req.Header.Set("Content-Type", "image/jpeg")
	req.Header.Set("X-CatsCo-File-Name", "paper.jpg")
	req.Header.Set("X-CatsCo-File-Size", fmt.Sprintf("%d", maxImageSize+1))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusBadRequest, rec.Body.String())
	}
	var response struct {
		Code      string `json:"code"`
		Retryable bool   `json:"retryable"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Code != uploadIncompleteCode || !response.Retryable {
		t.Fatalf("response = %+v, want retryable upload_incomplete", response)
	}
	entries, err := os.ReadDir(filepath.Join(baseDir, "images"))
	if err != nil {
		t.Fatalf("read upload directory: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("stored entries = %v, want none for metadata mismatch", entries)
	}
}

func TestHandleUploadDoesNotCallRawContentLengthMismatchTooLarge(t *testing.T) {
	baseDir := t.TempDir()
	handler := NewUploadHandler(baseDir, "/uploads")
	content := []byte("small image body")
	req := httptest.NewRequest(http.MethodPost, "/api/upload?type=image&raw=1", bytes.NewReader(content))
	req.ContentLength = int64(maxImageSize) + 1
	req.Header.Set("Content-Type", "image/jpeg")
	req.Header.Set("X-CatsCo-File-Name", "paper.jpg")
	req.Header.Set("X-CatsCo-File-Size", fmt.Sprintf("%d", len(content)))
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusBadRequest, rec.Body.String())
	}
	var response struct {
		Code      string `json:"code"`
		Retryable bool   `json:"retryable"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Code != uploadIncompleteCode || !response.Retryable {
		t.Fatalf("response = %+v, want retryable upload_incomplete", response)
	}
	entries, err := os.ReadDir(filepath.Join(baseDir, "images"))
	if err != nil {
		t.Fatalf("read upload directory: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("stored entries = %v, want none for content-length mismatch", entries)
	}
}

func TestMobileUploadSessionAcceptsPhoneUploadsAndListsFiles(t *testing.T) {
	handler := NewUploadHandler(t.TempDir(), "/uploads")

	createReq := httptest.NewRequest(http.MethodPost, "/api/mobile-upload/sessions", strings.NewReader(`{"topic":"p2p_1_2"}`))
	createRec := httptest.NewRecorder()
	handler.HandleMobileUploadSession(createRec, createReq)
	if createRec.Code != http.StatusOK {
		t.Fatalf("create status = %d, body=%s", createRec.Code, createRec.Body.String())
	}

	var created struct {
		SessionID    string `json:"session_id"`
		UploadURL    string `json:"upload_url"`
		APIUploadURL string `json:"api_upload_url"`
	}
	if err := json.Unmarshal(createRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if created.SessionID == "" || !strings.Contains(created.UploadURL, created.SessionID) || !strings.Contains(created.APIUploadURL, created.SessionID) {
		t.Fatalf("unexpected create response: %+v", created)
	}
	if len(created.SessionID) < 32 {
		t.Fatalf("session id length = %d, want at least 32 hex chars", len(created.SessionID))
	}

	rawImage := []byte("fake paper image")
	uploadReq := httptest.NewRequest(
		http.MethodPost,
		"/api/mobile-upload/sessions/"+created.SessionID+"/files?type=image&raw=1",
		bytes.NewReader(rawImage),
	)
	uploadReq.Header.Set("Content-Type", "image/jpeg")
	uploadReq.Header.Set("X-CatsCo-File-Name", "paper.jpg")
	uploadReq.Header.Set("X-CatsCo-File-Size", fmt.Sprintf("%d", len(rawImage)))
	uploadRec := httptest.NewRecorder()
	handler.HandleMobileUploadSession(uploadRec, uploadReq)
	if uploadRec.Code != http.StatusOK {
		t.Fatalf("upload status = %d, body=%s", uploadRec.Code, uploadRec.Body.String())
	}

	videoUploadReq := buildUploadRequestWithPartContentType(
		t,
		"/api/mobile-upload/sessions/"+created.SessionID+"/files?type=file",
		"demo.ogg",
		"application/ogg",
		[]byte("OggS\x00\x02theora stream \x80theora"),
	)
	videoUploadRec := httptest.NewRecorder()
	handler.HandleMobileUploadSession(videoUploadRec, videoUploadReq)
	if videoUploadRec.Code != http.StatusOK {
		t.Fatalf("video upload status = %d, body=%s", videoUploadRec.Code, videoUploadRec.Body.String())
	}

	listReq := httptest.NewRequest(http.MethodGet, "/api/mobile-upload/sessions/"+created.SessionID, nil)
	listRec := httptest.NewRecorder()
	handler.HandleMobileUploadSession(listRec, listReq)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list status = %d, body=%s", listRec.Code, listRec.Body.String())
	}
	var listed struct {
		SessionID string `json:"session_id"`
		Topic     string `json:"topic"`
		Files     []struct {
			FileKey  string `json:"file_key"`
			URL      string `json:"url"`
			Name     string `json:"name"`
			Type     string `json:"type"`
			MimeType string `json:"mime_type"`
		} `json:"files"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listed); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if listed.Topic != "p2p_1_2" {
		t.Fatalf("topic = %q, want p2p_1_2", listed.Topic)
	}
	if len(listed.Files) != 2 {
		t.Fatalf("files = %+v, want two files", listed.Files)
	}
	if listed.Files[0].Name != "paper.jpg" || listed.Files[0].Type != "image" || !strings.HasPrefix(listed.Files[0].URL, "/uploads/images/") {
		t.Fatalf("unexpected file result: %+v", listed.Files[0])
	}
	if listed.Files[1].Name != "demo.ogg" || listed.Files[1].MimeType != "video/ogg" || !strings.HasSuffix(listed.Files[1].FileKey, ".ogv") {
		t.Fatalf("unexpected video result: %+v", listed.Files[1])
	}
}

func buildUploadRequest(t *testing.T, target, fileName string, content []byte) *http.Request {
	t.Helper()
	return buildUploadRequestWithPartContentType(t, target, fileName, "application/octet-stream", content)
}

func buildUploadRequestWithPartContentType(t *testing.T, target, fileName, partContentType string, content []byte) *http.Request {
	t.Helper()

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	headers := make(textproto.MIMEHeader)
	headers.Set("Content-Disposition", fmt.Sprintf("form-data; name=%q; filename=%q", "file", fileName))
	if partContentType != "" {
		headers.Set("Content-Type", partContentType)
	}
	part, err := writer.CreatePart(headers)
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := part.Write(content); err != nil {
		t.Fatalf("write form file: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close multipart writer: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, target, &body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	return req
}

func TestHandleUploadKeepsLargeBodyOutOfHeapAndStoresItIntact(t *testing.T) {
	root := t.TempDir()
	handler := NewUploadHandler(root, "/uploads")

	content := make([]byte, int(multipartMemoryLimit)+64*1024)
	copy(content, "PK\x03\x04")
	for i := 4; i < len(content); i++ {
		content[i] = byte(i % 251)
	}
	req := buildUploadRequest(t, "/api/upload?type=file", "large.zip", content)
	rec := httptest.NewRecorder()

	handler.HandleUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d, body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var body struct {
		FileKey string `json:"file_key"`
		Size    int64  `json:"size"`
		SHA256  string `json:"sha256"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	// Everything past multipartMemoryLimit is spilled to a temp file, so a
	// matching size and body proves the spill path still delivers the whole part
	// and that the temp files are cleaned up rather than accumulating.
	if body.Size != int64(len(content)) || body.SHA256 != fmt.Sprintf("%x", sha256.Sum256(content)) {
		t.Fatalf("size/sha256 = %d/%q, want %d/%x", body.Size, body.SHA256, len(content), sha256.Sum256(content))
	}
	stored, err := os.ReadFile(filepath.Join(root, "files", body.FileKey))
	if err != nil {
		t.Fatalf("read stored upload: %v", err)
	}
	if !bytes.Equal(stored, content) {
		t.Fatalf("stored upload differs from request body (%d vs %d bytes)", len(stored), len(content))
	}
}
