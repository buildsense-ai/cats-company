package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/openchat/openchat/server/store/types"
)

const artifactScreenshotMaxImageBytes = 2 << 20
const artifactScreenshotMaxDimension = 2048

// Local receipt only for authenticated image uploads. No bearer proof in app
// payload, no upload DB migration and no change to existing upload response.
// Stored outside served upload directories, mode0600, so an untrusted URL cannot
// invent ownership and receipts survive this handler/server being recreated.
type artifactImageUploadReceipt struct {
	ActorUID int64  `json:"actor_uid"`
	FileKey  string `json:"file_key"`
	Size     int64  `json:"size"`
	SHA256   string `json:"sha256"`
}

func (h *UploadHandler) artifactReceiptDir() string {
	return filepath.Join(h.baseDir, ".artifact-image-receipts")
}
func (h *UploadHandler) rememberArtifactImageUpload(uid int64, key string, size int64, digest string) error {
	if uid <= 0 {
		return nil
	} // Legacy/mobile anonymous upload remains ordinary, never owned screenshot proof.
	if size <= 0 || size > artifactScreenshotMaxImageBytes || len(digest) != sha256.Size*2 {
		return nil
	}
	if _, err := hex.DecodeString(digest); err != nil {
		return errors.New("invalid screenshot upload digest")
	}
	receipt := artifactImageUploadReceipt{ActorUID: uid, FileKey: key, Size: size, SHA256: digest}
	if err := os.MkdirAll(h.artifactReceiptDir(), 0700); err != nil {
		return err
	}
	data, err := json.Marshal(receipt)
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(h.artifactReceiptDir(), ".receipt-")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	if _, err = temp.Write(data); err != nil {
		temp.Close()
		return err
	}
	if err = temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), filepath.Join(h.artifactReceiptDir(), key+".json"))
}

func (h *ArtifactOpenBindingHandler) SetUploadHandler(uploads *UploadHandler) { h.uploads = uploads }

func (h *UploadHandler) ownedArtifactScreenshot(ctx context.Context, uid int64, payload map[string]interface{}) (types.ContentBlock, error) {
	key, _ := payload["file_key"].(string)
	if !uploadFileNamePattern.MatchString(key) || !oneOf(strings.ToLower(filepath.Ext(key)), ".jpg", ".jpeg") {
		return types.ContentBlock{}, errors.New("screenshot file_key must name a JPEG image upload")
	}
	rawURL, _ := payload["url"].(string)
	canonicalURL := "/uploads/images/" + key
	// No request-host-derived origin or arbitrary URL fetch. Only own storage.
	if rawURL != canonicalURL && rawURL != strings.TrimRight(h.baseURL, "/")+"/images/"+key {
		return types.ContentBlock{}, errors.New("screenshot URL is not the canonical image upload")
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.RawPath != "" || parsed.ForceQuery {
		return types.ContentBlock{}, errors.New("invalid screenshot URL")
	}
	role, _ := payload["screenshot_role"].(string)
	mime, _ := payload["mime_type"].(string)
	if !oneOf(role, "full", "crop") || mime != "image/jpeg" {
		return types.ContentBlock{}, errors.New("screenshot requires full/crop role and image/jpeg")
	}
	claimedSize, sizeOK := imageEditInteger(payload["size"])
	claimedWidth, widthOK := imageEditInteger(payload["width"])
	claimedHeight, heightOK := imageEditInteger(payload["height"])
	if !sizeOK || claimedSize <= 0 || claimedSize > artifactScreenshotMaxImageBytes || !widthOK || !heightOK || claimedWidth <= 0 || claimedHeight <= 0 || claimedWidth > artifactScreenshotMaxDimension || claimedHeight > artifactScreenshotMaxDimension {
		return types.ContentBlock{}, errors.New("invalid screenshot budget or dimensions")
	}
	receiptFile, err := os.Open(filepath.Join(h.artifactReceiptDir(), key+".json"))
	if err != nil {
		return types.ContentBlock{}, errors.New("screenshot has no owned upload receipt")
	}
	receiptData, err := io.ReadAll(io.LimitReader(receiptFile, 4096+1))
	_ = receiptFile.Close()
	if err != nil || len(receiptData) > 4096 {
		return types.ContentBlock{}, errors.New("invalid screenshot upload receipt")
	}
	var receipt artifactImageUploadReceipt
	if json.Unmarshal(receiptData, &receipt) != nil || receipt.ActorUID != uid || receipt.FileKey != key || receipt.Size != int64(claimedSize) {
		return types.ContentBlock{}, errors.New("screenshot upload does not belong to actor or size mismatches")
	}
	path, cleanup, err := materializeUpload(ctx, h.storage, h.baseDir, "uploads/images/"+key, artifactScreenshotMaxImageBytes)
	if err != nil {
		return types.ContentBlock{}, errors.New("screenshot file unavailable")
	}
	defer cleanup()
	file, err := os.Open(path)
	if err != nil {
		return types.ContentBlock{}, errors.New("screenshot file unavailable")
	}
	data, err := io.ReadAll(io.LimitReader(file, artifactScreenshotMaxImageBytes+1))
	_ = file.Close()
	if err != nil || len(data) != claimedSize {
		return types.ContentBlock{}, errors.New("screenshot bytes exceed budget or changed")
	}
	digest := sha256.Sum256(data)
	if hex.EncodeToString(digest[:]) != receipt.SHA256 {
		return types.ContentBlock{}, errors.New("screenshot bytes changed after upload")
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width != claimedWidth || config.Height != claimedHeight {
		return types.ContentBlock{}, errors.New("screenshot JPEG dimensions mismatch")
	}
	if _, err := jpeg.Decode(bytes.NewReader(data)); err != nil {
		return types.ContentBlock{}, errors.New("screenshot is not a complete JPEG")
	}
	return types.ContentBlock{Type: "image", Payload: map[string]interface{}{
		"url": canonicalURL, "file_key": key, "name": "gateway-" + role + ".jpg", "mime_type": "image/jpeg", "size": claimedSize, "width": config.Width, "height": config.Height, "screenshot_role": role,
	}}, nil
}

// Canonicalize only bound annotation attachments; ordinary upload/send APIs keep
// their historical behavior. Text-only remains explicit by omitting images.
func (h *ArtifactOpenBindingHandler) validatedScreenshotBlocks(ctx context.Context, uid int64, blocks []types.ContentBlock, allowCropOnly bool) ([]types.ContentBlock, error) {
	imageCount := 0
	for _, block := range blocks {
		if block.Type == "image" {
			imageCount++
		}
	}
	if imageCount != 0 && imageCount != 2 && !(allowCropOnly && imageCount == 1) {
		return nil, errors.New("screenshot requires exactly full and crop")
	}
	images := make(map[string]types.ContentBlock, 2)
	seenKeys := make(map[string]bool, 2)
	result := make([]types.ContentBlock, 0, len(blocks))
	for _, block := range blocks {
		if block.Type == "text" {
			result = append(result, block)
			continue
		}
		if block.Type != "image" || h.uploads == nil {
			return nil, errors.New("bound attachments require owned screenshot images")
		}
		image, err := h.uploads.ownedArtifactScreenshot(ctx, uid, block.Payload)
		if err != nil {
			return nil, err
		}
		role := image.Payload["screenshot_role"].(string)
		key := image.Payload["file_key"].(string)
		if _, exists := images[role]; exists || seenKeys[key] {
			return nil, errors.New("duplicate screenshot role or upload")
		}
		images[role] = image
		seenKeys[key] = true
	}
	if len(images) == 0 {
		return result, nil
	}
	// A dedicated app review may omit the surrounding viewport. Every
	// submitted image still needs an owned upload receipt and a valid JPEG.
	if crop, ok := images["crop"]; allowCropOnly && ok && len(images) == 1 {
		return append(result, crop), nil
	}
	if len(images) != 2 {
		return nil, errors.New("screenshot requires exactly full and crop")
	}
	if images["crop"].Payload["width"].(int) > images["full"].Payload["width"].(int) || images["crop"].Payload["height"].(int) > images["full"].Payload["height"].(int) {
		return nil, fmt.Errorf("screenshot crop exceeds full viewport")
	}
	return append(result, images["full"], images["crop"]), nil
}

// Preserve the text blocks on app sends. Files build their own text from
// their canonical annotation document.
func (h *ArtifactOpenBindingHandler) validatedAnnotationBatch(ctx context.Context, uid int64, annotations []gatewayAnnotation, blocks []types.ContentBlock, review bool) ([]types.ContentBlock, error) {
	if len(annotations) <= 1 {
		return h.validatedScreenshotBlocks(ctx, uid, blocks, review)
	}
	ids := make([]string, len(annotations))
	for i, note := range annotations {
		ids[i] = note.ID
	}
	images, err := h.validatedSelectionImages(ctx, uid, ids, blocks, review)
	if err != nil {
		return nil, err
	}
	result := make([]types.ContentBlock, 0, len(blocks))
	for _, block := range blocks {
		if block.Type == "text" {
			result = append(result, block)
		}
	}
	// Some Agent clients forward the filename but discard structured image
	// fields. Keep the selection number even when other notes are text-only.
	for _, image := range images {
		image.Payload["name"] = fmt.Sprintf("gateway-%d-%s.jpg", image.Payload["annotation_index"], image.Payload["screenshot_role"])
	}
	return append(result, images...), nil
}

// Validate each selection's own full/crop pair before publishing anything.
// A text-only selection contributes no pair. Older single-selection clients
// have no annotation_id, which is unambiguous only for one selection.
func (h *ArtifactOpenBindingHandler) validatedSelectionImages(ctx context.Context, uid int64, ids []string, blocks []types.ContentBlock, allowCropOnly bool) ([]types.ContentBlock, error) {
	byID := make(map[string][]types.ContentBlock, len(ids))
	for _, id := range ids {
		byID[id] = nil
	}
	seen := make(map[string]bool)
	for _, block := range blocks {
		if block.Type == "text" {
			continue // The caller handles text separately.
		}
		rawID, supplied := block.Payload["annotation_id"]
		id, _ := rawID.(string)
		if !supplied && len(ids) == 1 {
			id = ids[0]
		}
		pair, known := byID[id]
		key, _ := block.Payload["file_key"].(string)
		if block.Type != "image" || !known || len(pair) >= 2 || key == "" || seen[key] {
			return nil, errors.New("invalid or reused annotation screenshot")
		}
		seen[key] = true
		byID[id] = append(pair, block)
	}

	images := make([]types.ContentBlock, 0, len(seen))
	for index, id := range ids {
		if len(byID[id]) == 0 {
			continue
		}
		pair, err := h.validatedScreenshotBlocks(ctx, uid, byID[id], allowCropOnly)
		if err != nil {
			return nil, err
		}
		for _, image := range pair {
			if len(ids) > 1 {
				image.Payload["annotation_id"] = id
				image.Payload["annotation_index"] = index + 1
			}
			images = append(images, image)
		}
	}
	return images, nil
}
