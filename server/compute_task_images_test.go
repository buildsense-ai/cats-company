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

// The dataset list answers the other half of "can my job run here": the nodes
// cannot download, so a job may only read what an operator staged.

func TestLoadComputeDataReadsTheStagedFiles(t *testing.T) {
	file := filepath.Join(t.TempDir(), "compute-data.json")
	body := `{"files":[{"path":"/home/galaxy/catsco-data/a.gz","bytes":12,"note":"矩阵"}]}`
	if err := os.WriteFile(file, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	files, err := loadComputeData(file)
	if err != nil {
		t.Fatalf("read staged data: %v", err)
	}
	if len(files) != 1 || files[0].Path != "/home/galaxy/catsco-data/a.gz" || files[0].Bytes != 12 {
		t.Fatalf("staged data = %#v", files)
	}
}

func TestLoadComputeDataIsOptional(t *testing.T) {
	files, err := loadComputeData(filepath.Join(t.TempDir(), "compute-data.json"))
	if err != nil || files != nil {
		t.Fatalf("missing file = %#v, %v; want nil, nil", files, err)
	}
}

func TestLoadComputeDataRejectsBadEntries(t *testing.T) {
	dir := t.TempDir()
	for name, body := range map[string]string{
		"relative":  `{"files":[{"path":"catsco-data/a.gz"}]}`,
		"duplicate": `{"files":[{"path":"/data/a"},{"path":"/data/a"}]}`,
		"unknown":   `{"files":[{"path":"/data/a","surprise":1}]}`,
	} {
		file := filepath.Join(dir, name+".json")
		if err := os.WriteFile(file, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadComputeData(file); err == nil {
			t.Fatalf("%s entry must be rejected", name)
		}
	}
}

func TestComputeTaskCatalogPublishesStagedData(t *testing.T) {
	handler := &ComputeTaskHandler{
		store: &computeSettlementStore{},
		data:  []computeTaskDataFile{{Path: "/home/galaxy/catsco-data/a.gz", Bytes: 12, Note: "矩阵"}},
	}
	_, structured, err := handler.taskCatalog(time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(structured)
	if err != nil {
		t.Fatal(err)
	}
	var body struct {
		Data []computeTaskDataFile `json:"data"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Data) != 1 || body.Data[0].Path != "/home/galaxy/catsco-data/a.gz" {
		t.Fatalf("catalog data = %#v", body.Data)
	}
}
