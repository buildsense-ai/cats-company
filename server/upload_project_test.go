package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestProjectFileAttachments(t *testing.T) {
	h := NewUploadHandler(t.TempDir(), "/uploads")
	data := []byte("project\x00\xff\x01")
	for _, ext := range strings.Fields("glb gltf bin obj mtl blend fbx skp max dwg ifc x_t exr hdr tiff psd ies vdb") {
		if !projectFileExts["."+ext] {
			t.Errorf("missing project format: %s", ext)
		}
	}
	for ext := range projectFileExts {
		if standardFileExts[ext] || allowedImageExts[ext] || isUploadPreviewableExtension(ext) {
			t.Errorf("format conflicts with an existing upload route: %s", ext)
		}
		name := "庭院.v2" + strings.ToUpper(ext)
		for _, raw := range []bool{false, true} {
			req := buildUploadRequest(t, "/api/upload?type=file", name, data)
			if raw {
				req = httptest.NewRequest(http.MethodPost, "/api/upload?type=file&raw=1", bytes.NewReader(data))
				req.Header.Set("Content-Type", "image/tiff")
				req.Header.Set(rawUploadFileNameHeader, url.PathEscape(name))
				req.Header.Set(rawUploadFileSizeHeader, fmt.Sprint(len(data)))
			}
			rec := httptest.NewRecorder()
			h.HandleUpload(rec, req)
			var p uploadPayload
			if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &p) != nil || p.Name != name || p.Type != "file" ||
				p.MimeType != "application/octet-stream" || !strings.HasSuffix(p.FileKey, ext) {
				t.Fatalf("%s raw=%v upload: %d %s", name, raw, rec.Code, rec.Body.String())
			}
			if err := h.ValidateArtifactSourcePath(p.URL); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			get := httptest.NewRecorder()
			h.HandleServeFile(get, httptest.NewRequest(http.MethodGet, p.URL, nil))
			if get.Code != 200 || !bytes.Equal(data, get.Body.Bytes()) || get.Header().Get("Content-Type") != "application/octet-stream" ||
				!strings.HasPrefix(get.Header().Get("Content-Disposition"), "attachment;") || get.Header().Get("X-Content-Type-Options") != "nosniff" {
				t.Fatalf("%s raw=%v download: %d %v", name, raw, get.Code, get.Header())
			}
		}
	}
	t.Logf("%d project extensions round-tripped via raw and multipart", len(projectFileExts))
}

func TestProjectFileAttachmentLimits(t *testing.T) {
	h := NewUploadHandler(t.TempDir(), "/uploads")
	for _, test := range []struct{ name, kind string }{
		{"scene.glb.exe", "file"}, {"scene.unknown", "file"}, {"scene", "file"},
		{"scene.glb", "image"}, {"light.exr", "image"}, {"vector.svg", "image"},
	} {
		w := httptest.NewRecorder()
		h.HandleUpload(w, buildUploadRequest(t, "/api/upload?type="+test.kind, test.name, []byte("data")))
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s as %s: got %d, want 400", test.name, test.kind, w.Code)
		}
	}
}
