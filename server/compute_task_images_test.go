package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The staged-image list is what a first-time caller reads before it asks for a
// container: the compute nodes cannot pull anything, so an image outside this
// list is refused rather than run.

func TestLoadComputeImagesReadsTheStagedReferences(t *testing.T) {
	file := filepath.Join(t.TempDir(), "compute-images.json")
	if err := os.WriteFile(file, []byte(`{"images":["python:3.11-slim","catsco/python-sci:3.11"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	images, err := loadComputeImages(file)
	if err != nil {
		t.Fatalf("read staged images: %v", err)
	}
	if len(images) != 2 || images[0] != "python:3.11-slim" || images[1] != "catsco/python-sci:3.11" {
		t.Fatalf("staged images = %v", images)
	}
}

func TestLoadComputeImagesIsOptional(t *testing.T) {
	// A deployment that has not published the list must still start.
	images, err := loadComputeImages(filepath.Join(t.TempDir(), "compute-images.json"))
	if err != nil || images != nil {
		t.Fatalf("missing file = %v, %v; want nil, nil", images, err)
	}
}

func TestLoadComputeImagesRejectsUnknownFieldsAndBadReferences(t *testing.T) {
	dir := t.TempDir()
	extra := filepath.Join(dir, "extra.json")
	if err := os.WriteFile(extra, []byte(`{"images":["ok:1"],"surprise":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadComputeImages(extra); err == nil {
		t.Fatal("a file with unknown fields must be rejected")
	}
	bad := filepath.Join(dir, "bad.json")
	if err := os.WriteFile(bad, []byte(`{"images":["has space:x"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadComputeImages(bad); err == nil {
		t.Fatal("an unusable reference must be rejected")
	}
}

func TestComputeTaskCatalogPublishesStagedImages(t *testing.T) {
	handler := &ComputeTaskHandler{store: &computeSettlementStore{}, images: []string{"python:3.11-slim"}}
	_, structured, err := handler.taskCatalog(time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(structured)
	if err != nil {
		t.Fatal(err)
	}
	var body struct {
		Images []string `json:"images"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Images) != 1 || body.Images[0] != "python:3.11-slim" {
		t.Fatalf("catalog images = %v", body.Images)
	}
}
