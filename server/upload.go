// Package server implements Cats Company file upload service.
package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	urlpath "path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
	"golang.org/x/text/unicode/norm"
)

const (
	maxUploadSizeMB           = 300
	maxImageSize              = maxUploadSizeMB << 20
	maxFileSize               = maxUploadSizeMB << 20
	maxMarkdownPreviewSizeMB  = 5
	maxMarkdownPreviewSize    = maxMarkdownPreviewSizeMB << 20
	uploadDir                 = "uploads"
	rawUploadQueryParam       = "raw"
	rawUploadQueryValue       = "1"
	rawUploadFileNameHeader   = "X-CatsCo-File-Name"
	rawUploadFileSizeHeader   = "X-CatsCo-File-Size"
	uploadPreviewQueryParam   = "preview"
	uploadIncompleteCode      = "upload_incomplete"
	uploadInvalidRequestCode  = "upload_invalid_request"
	uploadMetadataInvalidCode = "upload_metadata_invalid"
	uploadTooLargeCode        = "upload_too_large"
)

// multipartMemoryLimit is how much of a multipart body is buffered in the heap
// while the form is parsed; the rest spills to temp files and is streamed to its
// destination. This used to be the full 300MB size cap, so every large upload
// sat entirely in memory (2026-11-01: 288MB spreadsheets helped push a 7.5GB
// host into a global OOM kill).
const multipartMemoryLimit int64 = 16 << 20

var allowedImageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true, ".webp": true,
}

var allowedUploadDirs = map[string]bool{
	"images":   true,
	"files":    true,
	"feedback": true,
	"tutorial": true,
}

var uploadFileNamePattern = regexp.MustCompile(`^\d{8}_[a-f0-9]{32}\.[a-z0-9_]+$`)

// Allowed image MIME types
var allowedImageTypes = map[string]bool{
	"image/jpeg": true,
	"image/png":  true,
	"image/gif":  true,
	"image/webp": true,
}

func isAllowedImageContentType(contentType string) bool {
	if strings.TrimSpace(contentType) == "" {
		return true
	}
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return false
	}
	return allowedImageTypes[strings.ToLower(mediaType)]
}

const apkUploadMimeType = "application/vnd.android.package-archive"

// Some clients append a copy number after the APK extension.
var apkDuplicateSuffixPattern = regexp.MustCompile(`(?i)\.apk((?:\.[0-9]+)+| *\([0-9]+\))$`)

func uploadFileExtension(name string) string {
	if apkDuplicateSuffixPattern.MatchString(name) {
		return ".apk"
	}
	return strings.ToLower(filepath.Ext(name))
}

// Allowed file extensions (whitelist)
var standardFileExts = map[string]bool{
	".txt": true, ".pdf": true, ".doc": true, ".docx": true,
	".xls": true, ".xlsx": true, ".ppt": true, ".pptx": true,
	".zip": true, ".skill": true, ".rar": true, ".7z": true, ".apk": true,
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true, ".webp": true,
	".mp3": true, ".mp4": true, ".webm": true, ".ogg": true, ".ogv": true,
	".m4v": true, ".mov": true, ".wav": true, ".amr": true, ".opus": true,
	".aac": true, ".m4a": true, ".silk": true,
	".csv": true, ".json": true, ".xml": true,
	".html": true, ".htm": true,
	".md": true, ".go": true, ".py": true, ".js": true,
	".jsx": true, ".ts": true, ".tsx": true, ".rs": true, ".java": true,
	".c": true, ".cpp": true, ".h": true, ".css": true,
	".yaml": true, ".yml": true, ".sql": true, ".sh": true,
}

// Keep project files and their sidecars downloadable even when the host MIME
// database associates a suffix with an unrelated image, audio or text type.
var projectFileExts = func() map[string]bool {
	formats := []string{
		// 3D interchange, native scenes, animation and game assets.
		"glb gltf bin obj mtl fbx stl ply dae 3ds 3mf amf wrl x3d x3dv x3db off dxf lwo lws lxo cob",
		"usd usda usdc usdz abc drc mesh meshopt vrm bvh b3d kmz kml skp 3dm blend blend1 blend2",
		"max c4d ma mb hip hipnc hiplc hda hdalc hdanc ztl zpr zbp mud bip ksp uasset umap uproject unity unitypackage prefab asset",
		// CAD, BIM, engineering drawings and point clouds.
		"dwg dwf dwfx dwt dgn sat sab step stp stpz iges igs brep x_t x_b xmt_txt xmt_bin jt prt asm catpart catproduct catdrawing",
		"sldprt sldasm slddrw ipt iam idw f3d f3z fcstd scad 3dxml par psm ifc ifcxml ifczip rvt rfa rte rft nwd nwc nwf pln pla bim gbxml",
		"e57 las laz xyz pts ptx pcd rcp rcs splat ksplat spz geojson shp shx dbf prj gpkg dem asc",
		// Render engines, lighting, simulation caches and materials.
		"vrscene vrmesh vrmat vismat vrimg ass tx orbx ocs rib mtlx mdl ies ldt hdri cube 3dl ocio mat lib4d cgeo cproxy cxr udatasmith",
		"vdb nvdb bgeo geo sim mdd pc2 mc mcx bphys cache vtu vtk msh inp foam sbs sbsar spp sbsprs spsm",
		// Textures, design originals, RAW and production media (files only).
		"exr hdr rgbe pfm pic dpx cin tif tiff tga bmp dds ktx ktx2 basis ico avif heic heif jxl jp2 j2k psd psb ai eps indd idml afdesign afphoto kra xcf sketch fig",
		"dng cr2 cr3 nef arw raf orf rw2 pef raw aep aepx prproj mogrt drp dra fcpxml edl avi mkv mxf mpg mpeg mts m2ts flv wmv flac aif aiff srt vtt",
		// Bundles and accompanying compute data.
		"tar gz tgz bz2 tbz2 xz txz zst tzst lz4 npy npz h5 hdf5 h5ad h5mu loom parquet feather arrow tsv dat nc fits safetensors onnx gguf ipynb toml ini cfg log",
	}
	exts := make(map[string]bool)
	for _, group := range formats {
		for _, suffix := range strings.Fields(group) {
			exts["."+suffix] = true
		}
	}
	return exts
}()

var allowedFileExts = func() map[string]bool {
	exts := make(map[string]bool, len(standardFileExts)+len(projectFileExts))
	for ext := range standardFileExts {
		exts[ext] = true
	}
	for ext := range projectFileExts {
		exts[ext] = true
	}
	return exts
}()

// UploadHandler handles file upload requests.
type UploadHandler struct {
	baseDir        string
	baseURL        string
	storage        UploadStorage
	mobileSessions map[string]*mobileUploadSession
	mobileMu       sync.Mutex
	chunks         uploadChunks
	links          *chatLinks
	metrics        *transferMetrics
}

// ValidateArtifactSourcePath confirms that path names an existing uploaded file.
func (h *UploadHandler) ValidateArtifactSourcePath(value string) error {
	const prefix = "/uploads/files/"
	if h == nil || !strings.HasPrefix(value, prefix) {
		return errors.New("artifact source is not an uploaded file")
	}
	fileName := strings.TrimPrefix(value, prefix)
	if !uploadFileNamePattern.MatchString(fileName) || !allowedFileExts[strings.ToLower(filepath.Ext(fileName))] {
		return errors.New("artifact source file key is invalid")
	}
	if _, err := statUploadWithLocalFallback(context.Background(), h.storage, h.baseDir, "uploads/files/"+fileName); err != nil {
		return errors.New("artifact source file does not exist")
	}
	return nil
}

type mobileUploadSession struct {
	ID        string          `json:"session_id"`
	Topic     string          `json:"topic"`
	CreatedAt time.Time       `json:"created_at"`
	ExpiresAt time.Time       `json:"expires_at"`
	Files     []uploadPayload `json:"files"`
}

type uploadPayload struct {
	FileKey  string `json:"file_key"`
	URL      string `json:"url"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	SHA256   string `json:"sha256,omitempty"`
	Type     string `json:"type"`
	MimeType string `json:"mime_type"`
}

type countingReadCloser struct {
	io.ReadCloser
	bytesRead int64
}

func (r *countingReadCloser) Read(p []byte) (int, error) {
	n, err := r.ReadCloser.Read(p)
	r.bytesRead += int64(n)
	return n, err
}

// NewUploadHandler creates a new UploadHandler with local storage by default.
func NewUploadHandler(baseDir, baseURL string) *UploadHandler {
	_ = os.MkdirAll(filepath.Join(baseDir, "images"), 0755)
	_ = os.MkdirAll(filepath.Join(baseDir, "files"), 0755)
	_ = os.MkdirAll(filepath.Join(baseDir, "feedback"), 0755)
	_ = os.MkdirAll(filepath.Join(baseDir, "tutorial"), 0755)

	return &UploadHandler{
		baseDir:        baseDir,
		baseURL:        baseURL,
		storage:        NewLocalUploadStorage(baseDir),
		mobileSessions: make(map[string]*mobileUploadSession),
	}
}

func (h *UploadHandler) SetStorage(storage UploadStorage) {
	if storage != nil {
		h.storage = storage
	}
}

// HandleUpload handles POST /api/upload
func (h *UploadHandler) HandleUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeUploadJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	// Parse multipart form
	uploadType := r.URL.Query().Get("type") // "image" or "file"
	maxSize := maxFileSize
	isImageUpload := uploadType == "image" || uploadType == "feedback"
	if isImageUpload {
		maxSize = maxImageSize
	}
	if r.URL.Query().Get(rawUploadQueryParam) == rawUploadQueryValue {
		if payload, ok := h.receiveRawUpload(w, r, uploadType, maxSize, isImageUpload); ok {
			writeUploadJSON(w, http.StatusOK, payload)
		}
		return
	}

	if !parseUploadMultipart(w, r, maxSize) {
		return
	}
	defer r.MultipartForm.RemoveAll()

	file, header, err := r.FormFile("file")
	if err != nil {
		writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "no file provided"})
		return
	}
	defer file.Close()

	// Validate file extension
	ext := uploadFileExtension(header.Filename)
	if isImageUpload && !allowedImageExts[ext] {
		writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid image type"})
		return
	}
	if !isImageUpload && !allowedFileExts[ext] {
		writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "file type not allowed"})
		return
	}

	// For images, also validate MIME type
	if isImageUpload {
		contentType := header.Header.Get("Content-Type")
		if !isAllowedImageContentType(contentType) {
			writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid image type"})
			return
		}
	}

	// Preserve the audio/video distinction for Ogg containers in the stored key.
	storedExt, mimeType := normalizedUploadMetadata(ext, header.Header.Get("Content-Type"), file)
	fileKey := generateFileKey(storedExt)
	subDir := "files"
	if uploadType == "image" {
		subDir = "images"
	} else if uploadType == "feedback" {
		subDir = "feedback"
	}

	written, digest, err := saveUploadReader(r.Context(), h.storage, "uploads/"+subDir+"/"+fileKey, file, int64(maxSize), mimeType)
	if err != nil {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return
	}
	if uploadType == "image" {
		if err := h.rememberArtifactImageUpload(UIDFromContext(r.Context()), fileKey, written, digest); err != nil {
			writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload receipt failed"})
			return
		}
	}
	url := fmt.Sprintf("%s/%s/%s", h.baseURL, subDir, fileKey)

	writeUploadJSON(w, http.StatusOK, uploadPayload{
		FileKey:  fileKey,
		URL:      url,
		Name:     header.Filename,
		Size:     written,
		SHA256:   digest,
		Type:     uploadType,
		MimeType: mimeType,
	})
}

// HandleMobileUploadSession handles short-lived QR upload sessions.
func (h *UploadHandler) HandleMobileUploadSession(w http.ResponseWriter, r *http.Request) {
	basePath := "/api/mobile-upload/sessions"
	if r.URL.Path == basePath {
		if r.Method != http.MethodPost {
			writeUploadJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		h.handleCreateMobileUploadSession(w, r)
		return
	}

	if !strings.HasPrefix(r.URL.Path, basePath+"/") {
		writeUploadJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}

	rest := strings.TrimPrefix(r.URL.Path, basePath+"/")
	sessionID := rest
	isFileUpload := false
	if strings.HasSuffix(rest, "/files") {
		sessionID = strings.TrimSuffix(rest, "/files")
		isFileUpload = true
	}
	if sessionID == "" {
		writeUploadJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}

	if isFileUpload {
		if r.Method != http.MethodPost {
			writeUploadJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		h.handleMobileUploadFile(w, r, sessionID)
		return
	}

	if r.Method != http.MethodGet {
		writeUploadJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	h.handleGetMobileUploadSession(w, r, sessionID)
}

func (h *UploadHandler) handleCreateMobileUploadSession(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Topic string `json:"topic"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	sessionID := generateSessionID()
	now := time.Now().UTC()
	session := &mobileUploadSession{
		ID:        sessionID,
		Topic:     strings.TrimSpace(req.Topic),
		CreatedAt: now,
		ExpiresAt: now.Add(30 * time.Minute),
		Files:     []uploadPayload{},
	}

	h.mobileMu.Lock()
	h.mobileSessions[sessionID] = session
	h.mobileMu.Unlock()

	uploadPath := "/mobile-upload/" + sessionID
	apiUploadPath := "/api/mobile-upload/sessions/" + sessionID + "/files"
	uploadURL := uploadPath
	if baseURL := mobileUploadBaseURL(r); baseURL != "" {
		uploadURL = strings.TrimRight(baseURL, "/") + uploadPath
	}

	writeUploadJSON(w, http.StatusOK, map[string]interface{}{
		"session_id":              sessionID,
		"topic":                   session.Topic,
		"upload_url":              uploadURL,
		"relative_upload_url":     uploadPath,
		"api_upload_url":          apiUploadPath,
		"relative_api_upload_url": apiUploadPath,
		"expires_at":              session.ExpiresAt,
	})
}

func mobileUploadBaseURL(r *http.Request) string {
	if configured := strings.TrimSpace(os.Getenv("CATSCO_MOBILE_UPLOAD_BASE_URL")); configured != "" {
		return strings.TrimRight(configured, "/")
	}
	return requestOriginFromRequest(r)
}

func requestOriginFromRequest(r *http.Request) string {
	if r == nil {
		return ""
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if forwardedProto := strings.ToLower(firstForwardedValue(r.Header.Get("X-Forwarded-Proto"))); forwardedProto == "http" || forwardedProto == "https" {
		scheme = forwardedProto
	}
	host := strings.TrimSpace(r.Host)
	if forwardedHost := firstForwardedValue(r.Header.Get("X-Forwarded-Host")); forwardedHost != "" {
		host = forwardedHost
	}
	if host == "" {
		return ""
	}
	return scheme + "://" + host
}

func firstForwardedValue(value string) string {
	if value == "" {
		return ""
	}
	parts := strings.Split(value, ",")
	return strings.TrimSpace(parts[0])
}

func (h *UploadHandler) handleGetMobileUploadSession(w http.ResponseWriter, r *http.Request, sessionID string) {
	session := h.getMobileSession(sessionID)
	if session == nil {
		writeUploadJSON(w, http.StatusNotFound, map[string]string{"error": "session not found"})
		return
	}
	writeUploadJSON(w, http.StatusOK, session)
}

func (h *UploadHandler) handleMobileUploadFile(w http.ResponseWriter, r *http.Request, sessionID string) {
	session := h.getMobileSession(sessionID)
	if session == nil {
		writeUploadJSON(w, http.StatusNotFound, map[string]string{"error": "session not found"})
		return
	}

	uploadType := r.URL.Query().Get("type")
	if uploadType == "" {
		uploadType = "file"
	}
	maxSize := maxFileSize
	isImageUpload := uploadType == "image"
	if isImageUpload {
		maxSize = maxImageSize
	}
	if r.URL.Query().Get(rawUploadQueryParam) == rawUploadQueryValue {
		payload, ok := h.receiveRawUpload(w, r, uploadType, maxSize, isImageUpload)
		if !ok {
			return
		}
		h.mobileMu.Lock()
		if current := h.mobileSessions[sessionID]; current != nil {
			current.Files = append(current.Files, payload)
		}
		h.mobileMu.Unlock()
		writeUploadJSON(w, http.StatusOK, payload)
		return
	}

	if !parseUploadMultipart(w, r, maxSize) {
		return
	}
	defer r.MultipartForm.RemoveAll()

	file, header, err := r.FormFile("file")
	if err != nil {
		writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "no file provided"})
		return
	}
	defer file.Close()

	ext := uploadFileExtension(header.Filename)
	if isImageUpload && !allowedImageExts[ext] {
		writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid image type"})
		return
	}
	if !isImageUpload && !allowedFileExts[ext] {
		writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "file type not allowed"})
		return
	}
	if isImageUpload {
		contentType := header.Header.Get("Content-Type")
		if !isAllowedImageContentType(contentType) {
			writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid image type"})
			return
		}
	}

	storedExt, mimeType := normalizedUploadMetadata(ext, header.Header.Get("Content-Type"), file)
	fileKey := generateFileKey(storedExt)
	subDir := "files"
	if uploadType == "image" {
		subDir = "images"
	}
	written, digest, err := saveUploadReader(r.Context(), h.storage, "uploads/"+subDir+"/"+fileKey, file, int64(maxSize), mimeType)
	if err != nil {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return
	}

	payload := uploadPayload{
		FileKey:  fileKey,
		URL:      fmt.Sprintf("%s/%s/%s", h.baseURL, subDir, fileKey),
		Name:     header.Filename,
		Size:     written,
		SHA256:   digest,
		Type:     uploadType,
		MimeType: mimeType,
	}

	h.mobileMu.Lock()
	if current := h.mobileSessions[sessionID]; current != nil {
		current.Files = append(current.Files, payload)
	}
	h.mobileMu.Unlock()

	writeUploadJSON(w, http.StatusOK, payload)
}

func (h *UploadHandler) getMobileSession(sessionID string) *mobileUploadSession {
	h.mobileMu.Lock()
	defer h.mobileMu.Unlock()
	session := h.mobileSessions[sessionID]
	if session == nil {
		return nil
	}
	if time.Now().UTC().After(session.ExpiresAt) {
		delete(h.mobileSessions, sessionID)
		return nil
	}
	copySession := *session
	copySession.Files = append([]uploadPayload(nil), session.Files...)
	return &copySession
}

// HandleServeFile handles GET /uploads/* - serves uploaded files.
func (h *UploadHandler) HandleServeFile(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	relPath := strings.TrimPrefix(r.URL.Path, "/uploads/")
	cleanPath := urlpath.Clean("/" + relPath)
	parts := strings.Split(strings.TrimPrefix(cleanPath, "/"), "/")
	if len(parts) != 2 {
		http.NotFound(w, r)
		return
	}

	subDir, fileName := parts[0], parts[1]
	if !allowedUploadDirs[subDir] || !uploadFileNamePattern.MatchString(fileName) {
		http.NotFound(w, r)
		return
	}

	ext := strings.ToLower(filepath.Ext(fileName))
	if (subDir == "images" || subDir == "feedback") && !allowedImageExts[ext] {
		http.NotFound(w, r)
		return
	}
	if subDir == "files" && !allowedFileExts[ext] {
		http.NotFound(w, r)
		return
	}

	info, err := statUploadWithLocalFallback(r.Context(), h.storage, h.baseDir, "uploads/"+subDir+"/"+fileName)
	if err != nil {
		if h.storage != nil && h.storage.Remote() && !isUploadNotFound(err) {
			http.Error(w, "upload storage unavailable", http.StatusServiceUnavailable)
		} else {
			http.NotFound(w, r)
		}
		return
	}

	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	forceDownload := r.URL.Query().Get("download") == "1"
	if !forceDownload && r.URL.Query().Get(uploadPreviewQueryParam) == "1" {
		if subDir != "files" || !isUploadPreviewableExtension(ext) {
			http.NotFound(w, r)
			return
		}
		previewPath := ""
		if strings.EqualFold(ext, ".md") && r.Method != http.MethodHead && info.Size <= maxMarkdownPreviewSize {
			var cleanup func()
			previewPath, cleanup, err = materializeUpload(r.Context(), h.storage, h.baseDir, "uploads/"+subDir+"/"+fileName, maxMarkdownPreviewSize)
			if err != nil {
				http.Error(w, "preview unavailable", http.StatusServiceUnavailable)
				return
			}
			defer cleanup()
		}
		serveUploadPreviewPage(w, r, previewPath, fileName, ext, info.Size)
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	if forceDownload {
		downloadName := uploadDownloadName(r.URL.Query().Get("name"), fileName)
		disposition := contentDispositionForUploadFile(fileName, ext, true)
		if downloadName != fileName {
			disposition = mime.FormatMediaType("attachment", map[string]string{"filename": downloadName})
		}
		w.Header().Set("Content-Disposition", disposition)
	}
	if subDir == "files" {
		if !forceDownload {
			w.Header().Set("Content-Disposition", contentDispositionForUploadFile(fileName, ext, false))
		}
		if videoMime, ok := inlineVideoMimeType(ext); ok {
			w.Header().Set("Content-Type", videoMime)
		} else if audioMime, ok := inlineAudioMimeType(ext); ok {
			w.Header().Set("Content-Type", audioMime)
		} else if textMime, ok := staticUploadTextMimeType(ext); ok {
			w.Header().Set("Content-Type", textMime)
		} else if projectFileExts[ext] {
			w.Header().Set("Content-Type", "application/octet-stream")
		} else if ext == ".apk" {
			w.Header().Set("Content-Type", apkUploadMimeType)
		}
		if isHTMLUploadExtension(ext) && !forceDownload {
			w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-forms allow-popups allow-modals")
		}
	}
	if subDir == "files" && info.Size > maxFileSize {
		h.serveLargeFile(w, r, fileName, info.Size)
		return
	}
	path, cleanup, err := materializeUpload(r.Context(), h.storage, h.baseDir, "uploads/"+subDir+"/"+fileName, maxFileSize)
	if err != nil {
		http.Error(w, "upload storage unavailable", http.StatusServiceUnavailable)
		return
	}
	defer cleanup()
	file, err := os.Open(path)
	if err != nil {
		http.Error(w, "upload storage unavailable", http.StatusServiceUnavailable)
		return
	}
	defer file.Close()
	http.ServeContent(w, r, fileName, time.Time{}, file)
}

func serveUploadPreviewPage(w http.ResponseWriter, r *http.Request, fullPath, fileName, ext string, fileSize int64) {
	publicOrigin, err := configuredPublicBaseURL()
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		http.Error(w, "preview unavailable", http.StatusServiceUnavailable)
		return
	}

	name := sanitizeUploadPreviewName(r.URL.Query().Get("name"))
	if name == "" {
		name = fileName
	}
	kind := "PDF"
	if isHTMLUploadExtension(ext) {
		kind = "HTML"
	}
	isMarkdown := strings.EqualFold(ext, ".md")
	bodyClass := "media-preview-page"
	if isMarkdown {
		kind = "MARKDOWN"
		bodyClass = "markdown-preview-page"
	}
	if isMarkdown && fileSize > maxMarkdownPreviewSize {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		if r.Method != http.MethodHead {
			_, _ = fmt.Fprintf(w, "Markdown preview is limited to %dMB. Download the original file instead.\n", maxMarkdownPreviewSizeMB)
		}
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=300")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-src 'self'; media-src 'self'; img-src 'self' http: https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}

	isVideo := isInlineVideoExt(ext)
	if isVideo {
		kind = "VIDEO"
	}

	resourceURL := r.URL.Path
	downloadURL := resourceURL + "?" + url.Values{"download": {"1"}, "name": {name}}.Encode()
	pageURL := r.URL.RequestURI()
	ogImageURL := publicOrigin + "/pwa-512x512.png"
	ogVideoURL := publicOrigin + resourceURL
	canonicalURL := publicOrigin + pageURL
	escapedName := html.EscapeString(name)
	escapedKind := html.EscapeString(kind)
	escapedResourceURL := html.EscapeString(resourceURL)
	escapedDownloadURL := html.EscapeString(downloadURL)
	escapedPageURL := html.EscapeString(canonicalURL)
	escapedOGImageURL := html.EscapeString(ogImageURL)
	escapedOGVideoURL := html.EscapeString(ogVideoURL)
	escapedOGType := "website"
	mediaMetadata := ""
	previewElement := fmt.Sprintf(`<iframe src="%s" title="%s"%s></iframe>`,
		escapedResourceURL,
		escapedName,
		htmlAttributeForUploadPreview(ext),
	)
	if isVideo {
		escapedOGType = "video.other"
		videoMime, _ := inlineVideoMimeType(ext)
		mediaMetadata = fmt.Sprintf("  <meta property=\"og:video\" content=\"%s\">\n  <meta property=\"og:video:secure_url\" content=\"%s\">\n  <meta property=\"og:video:type\" content=\"%s\">\n",
			escapedOGVideoURL,
			escapedOGVideoURL,
			html.EscapeString(videoMime),
		)
		previewElement = fmt.Sprintf(`<video controls playsinline preload="metadata" src="%s" aria-label="%s">您的浏览器暂不支持视频播放。</video>`,
			escapedResourceURL,
			escapedName,
		)
	} else if isMarkdown {
		markdownHTML, renderErr := renderMarkdownUploadPreview(fullPath)
		if renderErr != nil {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			if errors.Is(renderErr, errMarkdownPreviewTooLarge) {
				http.Error(w, fmt.Sprintf("Markdown preview is limited to %dMB. Download the original file instead.", maxMarkdownPreviewSizeMB), http.StatusRequestEntityTooLarge)
				return
			}
			http.Error(w, "preview unavailable", http.StatusInternalServerError)
			return
		}
		previewElement = `<article class="markdown-preview">` + markdownHTML + `</article>`
	}

	_, _ = fmt.Fprintf(w, `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>%s</title>
  <link rel="canonical" href="%s">
  <meta name="description" content="在 CatsCo 中预览 %s 文件。">
  <meta property="og:type" content="%s">
  <meta property="og:site_name" content="CatsCo">
%s  <meta property="og:title" content="%s">
  <meta property="og:description" content="在 CatsCo 中预览 %s 文件。">
  <meta property="og:url" content="%s">
  <meta property="og:image" content="%s">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="512">
  <meta property="og:image:height" content="512">
  <meta property="og:image:alt" content="CatsCo 文件预览">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="%s">
  <meta name="twitter:description" content="在 CatsCo 中预览 %s 文件。">
  <meta name="twitter:image" content="%s">
  <style>
    :root {
      color-scheme: light dark;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --cc-bg: #fcfcfc;
      --cc-panel: #ffffff;
      --cc-control: #f2f2f4;
      --cc-border: #ececef;
      --cc-border-strong: #d8d8dc;
      --cc-text: #1f1f1f;
      --cc-text-secondary: #454549;
      --cc-muted: #747479;
      --cc-accent: #29bc95;
      --cc-accent-hover: #219f7e;
      --cc-accent-soft: rgba(41, 188, 149, 0.12);
      --cc-focus: rgba(41, 188, 149, 0.42);
      --cc-code: #f2f2f4;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --cc-bg: #151718;
        --cc-panel: #1a1c1d;
        --cc-control: #252829;
        --cc-border: rgba(184, 229, 216, 0.12);
        --cc-border-strong: rgba(198, 240, 228, 0.22);
        --cc-text: #f2f5f3;
        --cc-text-secondary: #c7d1cd;
        --cc-muted: #a0b2aa;
        --cc-accent: #29bc95;
        --cc-accent-hover: #7be0c1;
        --cc-accent-soft: rgba(41, 188, 149, 0.12);
        --cc-focus: rgba(123, 224, 193, 0.46);
        --cc-code: rgba(2, 14, 12, 0.78);
      }
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body { margin: 0; background: var(--cc-bg); color: var(--cc-text); }
    ::selection { background: var(--cc-accent-soft); color: var(--cc-text); }
    main { display: grid; gap: 16px; min-height: 100vh; padding: 24px; }
    main > header { display: grid; gap: 3px; }
    main > header > h1 { margin: 0; color: var(--cc-text); font-size: 20px; line-height: 1.35; overflow-wrap: anywhere; }
    main > header > p { margin: 0; color: var(--cc-muted); font-size: 13px; }
    iframe, video, .markdown-preview { display: block; width: 100%%; min-height: min(72vh, 900px); border: 0; border-radius: 12px; background: var(--cc-panel); }
    video { max-height: min(72vh, 900px); object-fit: contain; }

    .markdown-preview-page main {
      grid-template: "toolbar" auto "document" 1fr / minmax(0, 1fr);
      gap: 0;
      width: min(100%%, 800px);
      margin-inline: auto;
      padding: 0 20px 64px;
    }
    .markdown-preview-page main > header {
      grid-area: toolbar;
      position: sticky;
      top: 0;
      z-index: 2;
      align-content: center;
      min-width: 0;
      min-height: 68px;
      padding: 12px 64px;
      background: var(--cc-bg);
      text-align: center;
    }
    .markdown-preview-page main > header > h1 {
      overflow: hidden;
      color: var(--cc-text);
      font-size: 16px;
      font-weight: 700;
      letter-spacing: 0;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .markdown-preview-page main > header > p { color: var(--cc-muted); font-size: 12px; }
    .markdown-preview-page .markdown-preview {
      grid-area: document;
      width: 100%%;
      max-width: none;
      min-height: calc(100vh - 132px);
      margin: 0;
      padding: clamp(40px, 7vw, 64px) clamp(28px, 8vw, 64px) 72px;
      border: 1px solid var(--cc-border);
      border-radius: 16px;
      background: var(--cc-panel);
      color: var(--cc-text-secondary);
      font-size: 16px;
      line-height: 1.75;
      overflow-wrap: anywhere;
    }
    .markdown-preview > :first-child { margin-top: 0; }
    .markdown-preview > :last-child { margin-bottom: 0; }
    .markdown-preview h1, .markdown-preview h2, .markdown-preview h3, .markdown-preview h4, .markdown-preview h5, .markdown-preview h6 {
      scroll-margin-top: 92px;
      margin: 1.7em 0 0.6em;
      color: var(--cc-text);
      line-height: 1.3;
    }
    .markdown-preview h1 { font-size: clamp(1.75rem, 5vw, 2.25rem); letter-spacing: 0; }
    .markdown-preview h2 { padding-bottom: 0.3em; border-bottom: 1px solid var(--cc-border); font-size: 1.5rem; letter-spacing: 0; }
    .markdown-preview h3 { font-size: 1.2rem; }
    .markdown-preview h4, .markdown-preview h5, .markdown-preview h6 { font-size: 1rem; }
    .markdown-preview p, .markdown-preview ul, .markdown-preview ol { margin: 0 0 1em; }
    .markdown-preview ul, .markdown-preview ol { padding-inline-start: 1.5em; }
    .markdown-preview li + li { margin-top: 0.25em; }
    .markdown-preview strong { color: var(--cc-text); font-weight: 650; }
    .markdown-preview a { color: var(--cc-accent); text-decoration-thickness: 1px; text-underline-offset: 0.2em; }
    .markdown-preview a:hover { color: var(--cc-accent-hover); text-decoration-thickness: 2px; }
    .markdown-preview a:focus-visible, nav > a:focus-visible { outline: 3px solid var(--cc-focus); outline-offset: 3px; }
    .markdown-preview hr { height: 1px; margin: 2em 0; border: 0; background: var(--cc-border); }
    .markdown-preview pre { overflow: auto; margin: 1.25em 0; padding: 18px 20px; border-radius: 12px; background: var(--cc-code); scrollbar-color: var(--cc-muted) transparent; }
    .markdown-preview code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 0.9em; }
    .markdown-preview :not(pre) > code { padding: 2px 5px; border-radius: 5px; background: var(--cc-code); color: var(--cc-text); }
    .markdown-preview table { display: block; max-width: 100%%; margin: 1.25em 0; overflow-x: auto; border-spacing: 0; border-collapse: separate; scrollbar-color: var(--cc-muted) transparent; }
    .markdown-preview th, .markdown-preview td { padding: 9px 12px; border: 0; border-right: 1px solid var(--cc-border); border-bottom: 1px solid var(--cc-border); text-align: left; white-space: nowrap; }
    .markdown-preview th { background: var(--cc-control); color: var(--cc-text); font-size: 0.9em; font-weight: 650; }
    .markdown-preview tr > :first-child { border-left: 1px solid var(--cc-border); }
    .markdown-preview thead tr:first-child > * { border-top: 1px solid var(--cc-border); }
    .markdown-preview thead tr:first-child > :first-child { border-start-start-radius: 8px; }
    .markdown-preview thead tr:first-child > :last-child { border-start-end-radius: 8px; }
    .markdown-preview tbody tr:last-child > :first-child { border-end-start-radius: 8px; }
    .markdown-preview tbody tr:last-child > :last-child { border-end-end-radius: 8px; }
    .markdown-preview blockquote { margin: 1.25em 0; padding: 2px 0 2px 16px; border-inline-start: 1px solid var(--cc-border-strong); color: var(--cc-muted); }
    .markdown-preview blockquote > :last-child { margin-bottom: 0; }
    .markdown-preview img { display: block; max-width: 100%%; height: auto; margin: 1.5em auto; border-radius: 12px; }

    nav { display: flex; flex-wrap: wrap; gap: 8px; }
    nav > a {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      padding: 0;
      border: 1px solid var(--cc-border);
      border-radius: 10px;
      background: var(--cc-control);
      color: var(--cc-text-secondary);
      text-decoration: none;
      transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease, transform 140ms ease;
    }
    nav > a:hover { border-color: var(--cc-border-strong); background: var(--cc-accent-soft); color: var(--cc-accent-hover); }
    nav > a:active { transform: translateY(1px); }
    nav svg { width: 17px; height: 17px; flex: 0 0 auto; }
    nav > a span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%%); white-space: nowrap; }
    .markdown-preview-page nav {
      grid-area: toolbar;
      position: sticky;
      top: 0;
      z-index: 3;
      align-self: start;
      justify-self: end;
      flex-wrap: nowrap;
      padding: 14px 0;
    }

    @media (max-width: 640px) {
      .markdown-preview-page main {
        grid-template: "toolbar" auto "document" 1fr / minmax(0, 1fr);
        width: 100%%;
        padding: 0;
      }
      .markdown-preview-page main > header {
        grid-area: toolbar;
        min-height: 62px;
        padding: 11px 64px;
        border-bottom: 1px solid var(--cc-border);
      }
      .markdown-preview-page main > header > h1 { font-size: 15px; }
      .markdown-preview-page nav {
        grid-area: toolbar;
        position: sticky;
        justify-self: end;
        padding: 9px 12px;
      }
      .markdown-preview-page nav > a { width: 44px; height: 44px; }
      .markdown-preview-page .markdown-preview {
        min-height: calc(100vh - 62px);
        padding: 36px 20px 52px;
        border-right: 0;
        border-left: 0;
        border-radius: 0;
      }
      .markdown-preview h1, .markdown-preview h2, .markdown-preview h3, .markdown-preview h4, .markdown-preview h5, .markdown-preview h6 { scroll-margin-top: 76px; }
      .markdown-preview table { margin-inline: -20px; padding-inline: 20px; }
    }
    @media (prefers-reduced-motion: reduce) {
      html { scroll-behavior: auto; }
      nav > a { transition: none; }
    }
  </style>
</head>
<body class="%s">
  <main>
    <header>
      <h1>%s</h1>
      <p>%s 文件预览</p>
    </header>
    %s
    <nav aria-label="文件操作">
      <a href="%s" download aria-label="下载文件" title="下载文件">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
        <span>下载文件</span>
      </a>
    </nav>
  </main>
</body>
</html>
`, escapedName, escapedPageURL, escapedKind, escapedOGType, mediaMetadata, escapedName, escapedKind, escapedPageURL, escapedOGImageURL,
		escapedName, escapedKind, escapedOGImageURL, bodyClass, escapedName, escapedKind, previewElement,
		escapedDownloadURL)
}

var errMarkdownPreviewTooLarge = errors.New("markdown preview exceeds size limit")

type markdownHeadingIDTransformer struct{}

func (markdownHeadingIDTransformer) Transform(document *ast.Document, reader text.Reader, _ parser.Context) {
	usedIDs := make(map[string]struct{})
	_ = ast.Walk(document, func(node ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering || node.Kind() != ast.KindHeading {
			return ast.WalkContinue, nil
		}

		baseID := markdownHeadingSlug(string(node.Text(reader.Source())))
		headingID := baseID
		for suffix := 2; ; suffix++ {
			if _, exists := usedIDs[headingID]; !exists {
				break
			}
			headingID = fmt.Sprintf("%s-%d", baseID, suffix)
		}
		usedIDs[headingID] = struct{}{}
		node.SetAttributeString("id", headingID)
		return ast.WalkContinue, nil
	})
}

func markdownHeadingSlug(value string) string {
	normalized := norm.NFKD.String(strings.ToLower(strings.TrimSpace(value)))
	var slug strings.Builder
	pendingHyphen := false
	for _, char := range normalized {
		switch {
		case unicode.Is(unicode.Mn, char):
			continue
		case unicode.IsLetter(char) || unicode.IsDigit(char):
			if pendingHyphen && slug.Len() > 0 {
				slug.WriteByte('-')
			}
			slug.WriteRune(char)
			pendingHyphen = false
		case unicode.IsSpace(char) || char == '_' || char == '-':
			pendingHyphen = slug.Len() > 0
		}
	}
	if slug.Len() == 0 {
		return "section"
	}
	return slug.String()
}

func renderMarkdownUploadPreview(fullPath string) (string, error) {
	file, err := os.Open(fullPath)
	if err != nil {
		return "", err
	}
	defer file.Close()

	source, err := io.ReadAll(io.LimitReader(file, maxMarkdownPreviewSize+1))
	if err != nil {
		return "", err
	}
	if len(source) > maxMarkdownPreviewSize {
		return "", errMarkdownPreviewTooLarge
	}

	var rendered bytes.Buffer
	renderer := goldmark.New(
		goldmark.WithExtensions(extension.GFM),
		goldmark.WithParserOptions(
			parser.WithASTTransformers(util.Prioritized(markdownHeadingIDTransformer{}, 100)),
		),
	)
	if err := renderer.Convert(source, &rendered); err != nil {
		return "", err
	}
	return rendered.String(), nil
}

func htmlAttributeForUploadPreview(ext string) string {
	if isHTMLUploadExtension(ext) {
		return ` sandbox="allow-scripts allow-forms allow-popups allow-modals"`
	}
	return ""
}

func sanitizeUploadPreviewName(value string) string {
	value = strings.Map(func(char rune) rune {
		if char < 0x20 || char == 0x7f {
			return -1
		}
		return char
	}, strings.TrimSpace(value))
	if value == "" {
		return ""
	}
	runes := []rune(value)
	if len(runes) > 240 {
		value = string(runes[:240])
	}
	return value
}

func requestAbsoluteURL(path string) (string, error) {
	origin, err := configuredPublicBaseURL()
	if err != nil {
		return "", err
	}
	return origin + path, nil
}

// staticUploadTextMimeType pins the Content-Type of text uploads whose type the
// runtime MIME database cannot supply. Go's builtin table has no entry for
// Markdown, and the server image installs no mailcap package, so there is no
// /etc/mime.types either. Left unpinned, http.ServeFile sniffs the body and
// reports text/plain.
func staticUploadTextMimeType(ext string) (string, bool) {
	switch strings.ToLower(ext) {
	case ".md":
		return "text/markdown; charset=utf-8", true
	}
	return "", false
}

// The display name comes from message metadata, while the storage key remains
// the only path used to read the file. Keep its real extension in the download.
func uploadDownloadName(name, storedName string) string {
	name = sanitizeUploadPreviewName(name)
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	if name == "" || name == "." || name == ".." {
		return storedName
	}
	ext := filepath.Ext(storedName)
	if strings.EqualFold(ext, ".apk") {
		name = apkDuplicateSuffixPattern.ReplaceAllString(name, "${1}"+ext)
	}
	if !strings.EqualFold(filepath.Ext(name), ext) {
		name += ext
	}
	return name
}

func contentDispositionForUploadFile(fileName, ext string, forceDownload bool) string {
	if forceDownload {
		// Always name the file. With a bare "attachment" the browser derives the
		// saved name from the URL, and a query string (?download=1) makes Chrome
		// stop trusting the URL extension: it then falls back to the type-derived
		// suffix, so a text/plain response for a .md upload lands as .txt.
		return fmt.Sprintf("attachment; filename=%q", fileName)
	}
	disposition := "attachment"
	if strings.EqualFold(ext, ".pdf") || isHTMLUploadExtension(ext) || isInlineVideoExt(ext) || isInlineAudioExt(ext) {
		disposition = "inline"
	}
	return fmt.Sprintf("%s; filename=%q", disposition, fileName)
}

func isInlineVideoExt(ext string) bool {
	_, ok := inlineVideoMimeType(ext)
	return ok
}

func inlineVideoMimeType(ext string) (string, bool) {
	switch strings.ToLower(ext) {
	case ".mp4", ".m4v":
		return "video/mp4", true
	case ".webm":
		return "video/webm", true
	case ".ogv":
		return "video/ogg", true
	case ".mov":
		return "video/quicktime", true
	default:
		return "", false
	}
}

func isInlineAudioExt(ext string) bool {
	_, ok := inlineAudioMimeType(ext)
	return ok
}

func inlineAudioMimeType(ext string) (string, bool) {
	switch strings.ToLower(ext) {
	case ".mp3":
		return "audio/mpeg", true
	case ".ogg":
		return "audio/ogg", true
	case ".wav":
		return "audio/wav", true
	default:
		return "", false
	}
}

func isHTMLUploadExtension(ext string) bool {
	switch strings.ToLower(ext) {
	case ".html", ".htm":
		return true
	default:
		return false
	}
}

func isUploadPreviewableExtension(ext string) bool {
	return strings.EqualFold(ext, ".pdf") || strings.EqualFold(ext, ".md") || isHTMLUploadExtension(ext) || isInlineVideoExt(ext)
}

func normalizedUploadMimeType(ext, headerType string) string {
	if projectFileExts[ext] {
		return "application/octet-stream"
	}
	if videoMime, ok := inlineVideoMimeType(ext); ok {
		return videoMime
	}
	if audioMime, ok := inlineAudioMimeType(ext); ok {
		return audioMime
	}
	// Opus is intentionally download-only in the web client. Do not let the
	// host MIME table or an upstream audio/ogg response erase its extension
	// distinction, otherwise the client could mistake it for a supported Ogg
	// attachment and render a broken inline player.
	if strings.EqualFold(ext, ".opus") {
		return "audio/opus"
	}

	switch strings.ToLower(ext) {
	case ".md":
		return "text/markdown"
	case ".csv":
		return "text/csv"
	case ".json":
		return "application/json"
	case ".xml":
		return "application/xml"
	case ".apk":
		return apkUploadMimeType
	}

	// Preserve channel-provided audio types before consulting the host MIME
	// database. Legacy formats can otherwise be mislabeled by that database.
	if mediaType, _, err := mime.ParseMediaType(headerType); err == nil && strings.HasPrefix(strings.ToLower(mediaType), "audio/") {
		return strings.ToLower(mediaType)
	}

	if extType := mime.TypeByExtension(strings.ToLower(ext)); extType != "" {
		if mediaType, _, err := mime.ParseMediaType(extType); err == nil && mediaType != "" {
			return mediaType
		}
	}

	if mediaType, _, err := mime.ParseMediaType(headerType); err == nil && mediaType != "" {
		return mediaType
	}

	return "application/octet-stream"
}

func normalizedUploadMetadata(ext, headerType string, file io.ReaderAt) (string, string) {
	storedExt := normalizedUploadExtension(ext, headerType, file)
	return storedExt, normalizedUploadMimeType(storedExt, headerType)
}

func normalizedUploadExtension(ext, headerType string, file io.ReaderAt) string {
	if projectFileExts[ext] {
		return ext
	}
	mediaType, _, _ := mime.ParseMediaType(headerType)
	if strings.EqualFold(mediaType, "audio/opus") {
		// The web client intentionally keeps Opus download-only. A channel may
		// label such media as an Ogg file, but retaining .ogg would make the
		// stored URL look previewable and serve it inline.
		return ".opus"
	}
	if !strings.EqualFold(ext, ".ogg") {
		return ext
	}
	mediaType, _, err := mime.ParseMediaType(headerType)
	if (err == nil && strings.EqualFold(mediaType, "video/ogg")) || containsTheoraIdentificationHeader(file) {
		return ".ogv"
	}
	return ext
}

func containsTheoraIdentificationHeader(file io.ReaderAt) bool {
	if file == nil {
		return false
	}
	probe := make([]byte, 64<<10)
	n, _ := file.ReadAt(probe, 0)
	return bytes.Contains(probe[:n], []byte("\x80theora"))
}

func (h *UploadHandler) receiveRawUpload(
	w http.ResponseWriter,
	r *http.Request,
	uploadType string,
	maxSize int,
	isImageUpload bool,
) (uploadPayload, bool) {
	encodedName := strings.TrimSpace(r.Header.Get(rawUploadFileNameHeader))
	expectedSize, sizeErr := strconv.ParseInt(strings.TrimSpace(r.Header.Get(rawUploadFileSizeHeader)), 10, 64)
	decodedName, nameErr := url.PathUnescape(encodedName)
	fileName := filepath.Base(strings.ReplaceAll(decodedName, "\\", "/"))
	if encodedName == "" || nameErr != nil || sizeErr != nil || expectedSize < 0 || fileName == "" || fileName == "." {
		writeUploadMetadataInvalid(w)
		return uploadPayload{}, false
	}
	ext := uploadFileExtension(fileName)
	if isImageUpload && !allowedImageExts[ext] {
		writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid image type"})
		return uploadPayload{}, false
	}
	if !isImageUpload && !allowedFileExts[ext] {
		writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "file type not allowed"})
		return uploadPayload{}, false
	}
	contentType := r.Header.Get("Content-Type")
	if isImageUpload && !isAllowedImageContentType(contentType) {
		writeUploadJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid image type"})
		return uploadPayload{}, false
	}

	if r.Header.Get("Content-Range") != "" || r.Header.Get("X-CatsCo-Upload-Id") != "" {
		if uploadType != "file" || r.URL.Path != "/api/upload" || allowedImageExts[ext] {
			writeUploadInvalidRequest(w)
			return uploadPayload{}, false
		}
		return h.receiveChunk(w, r, fileName, expectedSize)
	}

	subDir := "files"
	if uploadType == "image" {
		subDir = "images"
	} else if uploadType == "feedback" {
		subDir = "feedback"
	}
	destinationDir := uploadStagingDir()
	if err := os.MkdirAll(destinationDir, 0700); err != nil {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return uploadPayload{}, false
	}
	temp, err := os.CreateTemp(destinationDir, "raw-upload-*")
	if err != nil {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return uploadPayload{}, false
	}
	tempPath := temp.Name()
	defer func() {
		_ = temp.Close()
		if tempPath != "" {
			_ = os.Remove(tempPath)
		}
	}()

	declaredContentLength := r.ContentLength
	r.Body = http.MaxBytesReader(w, r.Body, int64(maxSize))
	written, copyErr := io.Copy(temp, r.Body)
	if copyErr != nil {
		var maxBytesError *http.MaxBytesError
		if errors.As(copyErr, &maxBytesError) {
			writeUploadTooLarge(w)
			return uploadPayload{}, false
		}
		var pathError *os.PathError
		if errors.As(copyErr, &pathError) {
			log.Printf("[upload] raw storage failure path=%q user_agent=%q err=%v",
				r.URL.Path, r.UserAgent(), copyErr)
			writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
			return uploadPayload{}, false
		}
		log.Printf("[upload] interrupted raw body path=%q expected_size=%d written=%d user_agent=%q err=%v",
			r.URL.Path, expectedSize, written, r.UserAgent(), copyErr)
		writeUploadIncomplete(w)
		return uploadPayload{}, false
	}
	if declaredContentLength >= 0 && written != declaredContentLength {
		if written > declaredContentLength {
			writeUploadMetadataInvalid(w)
			return uploadPayload{}, false
		}
		log.Printf("[upload] incomplete raw content length path=%q content_length=%d written=%d user_agent=%q",
			r.URL.Path, declaredContentLength, written, r.UserAgent())
		writeUploadIncomplete(w)
		return uploadPayload{}, false
	}
	if written != expectedSize {
		if written > expectedSize {
			writeUploadMetadataInvalid(w)
			return uploadPayload{}, false
		}
		log.Printf("[upload] incomplete raw body path=%q expected_size=%d written=%d user_agent=%q",
			r.URL.Path, expectedSize, written, r.UserAgent())
		writeUploadIncomplete(w)
		return uploadPayload{}, false
	}

	storedExt, mimeType := normalizedUploadMetadata(ext, contentType, temp)
	fileKey := generateFileKey(storedExt)
	if err := temp.Chmod(0644); err != nil {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return uploadPayload{}, false
	}
	if err := temp.Sync(); err != nil {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return uploadPayload{}, false
	}
	if err := temp.Close(); err != nil {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return uploadPayload{}, false
	}
	written, digest, err := persistStagedUpload(r.Context(), h.storage, "uploads/"+subDir+"/"+fileKey, tempPath, mimeType)
	if err != nil {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return uploadPayload{}, false
	}
	if uploadType == "image" {
		if err := h.rememberArtifactImageUpload(UIDFromContext(r.Context()), fileKey, written, digest); err != nil {
			writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload receipt failed"})
			return uploadPayload{}, false
		}
	}
	return uploadPayload{
		FileKey:  fileKey,
		URL:      fmt.Sprintf("%s/%s/%s", h.baseURL, subDir, fileKey),
		Name:     fileName,
		Size:     written,
		SHA256:   digest,
		Type:     uploadType,
		MimeType: mimeType,
	}, true
}
func parseUploadMultipart(w http.ResponseWriter, r *http.Request, maxSize int) bool {
	body := &countingReadCloser{ReadCloser: r.Body}
	r.Body = http.MaxBytesReader(w, body, int64(maxSize))
	if err := r.ParseMultipartForm(multipartMemoryLimit); err != nil {
		var maxBytesError *http.MaxBytesError
		if errors.As(err, &maxBytesError) {
			writeUploadTooLarge(w)
			return false
		}

		var pathError *os.PathError
		if errors.As(err, &pathError) {
			log.Printf("[upload] multipart storage failure path=%q user_agent=%q err=%v",
				r.URL.Path, r.UserAgent(), err)
			writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
			return false
		}

		if isUploadBodyInterrupted(err, r.ContentLength, body.bytesRead) {
			log.Printf("[upload] incomplete multipart path=%q content_length=%d user_agent=%q err=%v",
				r.URL.Path, r.ContentLength, r.UserAgent(), err)
			writeUploadIncomplete(w)
			return false
		}

		log.Printf("[upload] invalid multipart path=%q content_length=%d user_agent=%q err=%v",
			r.URL.Path, r.ContentLength, r.UserAgent(), err)
		writeUploadInvalidRequest(w)
		return false
	}
	return true
}

func isUploadBodyInterrupted(err error, contentLength, bytesRead int64) bool {
	interrupted := errors.Is(err, io.EOF) ||
		errors.Is(err, io.ErrUnexpectedEOF) ||
		errors.Is(err, context.Canceled) ||
		errors.Is(err, context.DeadlineExceeded)
	var networkError net.Error
	interrupted = interrupted || errors.As(err, &networkError)
	if !interrupted {
		return false
	}
	if contentLength >= 0 {
		return bytesRead < contentLength
	}
	return true
}

func writeUploadTooLarge(w http.ResponseWriter) {
	writeUploadJSON(w, http.StatusRequestEntityTooLarge, map[string]interface{}{
		"code":        uploadTooLargeCode,
		"error":       fmt.Sprintf("file too large; maximum supported size is %dMB", maxUploadSizeMB),
		"max_size_mb": maxUploadSizeMB,
	})
}

func writeUploadIncomplete(w http.ResponseWriter) {
	writeUploadJSON(w, http.StatusBadRequest, map[string]interface{}{
		"code":      uploadIncompleteCode,
		"error":     "upload request is incomplete; please retry",
		"retryable": true,
	})
}

func writeUploadMetadataInvalid(w http.ResponseWriter) {
	writeUploadJSON(w, http.StatusBadRequest, map[string]interface{}{
		"code":      uploadMetadataInvalidCode,
		"error":     "upload metadata is invalid",
		"retryable": false,
	})
}

func writeUploadInvalidRequest(w http.ResponseWriter) {
	writeUploadJSON(w, http.StatusBadRequest, map[string]interface{}{
		"code":      uploadInvalidRequestCode,
		"error":     "upload request is invalid",
		"retryable": false,
	})
}

func generateFileKey(ext string) string {
	b := make([]byte, 16)
	rand.Read(b)
	ts := time.Now().Format("20060102")
	return fmt.Sprintf("%s_%s%s", ts, hex.EncodeToString(b), ext)
}

func generateSessionID() string {
	b := make([]byte, 16)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// writeUploadJSON writes a JSON response (local to upload to avoid conflict with friends.go writeJSON).
func writeUploadJSON(w http.ResponseWriter, status int, data interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}
