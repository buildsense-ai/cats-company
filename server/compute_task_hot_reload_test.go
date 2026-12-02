package server

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeCatalogFixture(t *testing.T, dir, sku string) {
	t.Helper()
	catalog := `[{"id":"` + sku + `","logical_cpus":2,"memory_mib":3400,` +
		`"tariff":{"cny_micros_per_node_period":300000,"rate_period_s":3600,"billing_increment_s":60,` +
		`"valid_until":"` + time.Now().UTC().Add(time.Hour).Format(time.RFC3339) + `"}}]`
	if err := os.WriteFile(filepath.Join(dir, "compute-task-catalog.json"), []byte(catalog), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "compute-images.json"), []byte(`{"images":["python:3.11-slim"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "compute-data.json"), []byte(`{"files":[{"path":"/home/galaxy/catsco-data/x.txt"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
}

// A tariff review is an operator editing a file, so the server must publish the
// new price without a restart. A broken edit must keep the last good catalog:
// a typo in JSON is not a reason to stop selling.
func TestComputeTaskCatalogHotReload(t *testing.T) {
	dir := t.TempDir()
	writeCatalogFixture(t, dir, "c8e.large.2")
	handler := &ComputeTaskHandler{catalogPath: filepath.Join(dir, "compute-task-catalog.json")}
	if err := handler.ReloadCatalog(); err != nil {
		t.Fatalf("reload: %v", err)
	}
	skus, images, data := handler.currentCatalog()
	if len(skus) != 1 || skus[0].ID != "c8e.large.2" || len(images) != 1 || len(data) != 1 {
		t.Fatalf("first reload: skus=%+v images=%+v data=%+v", skus, images, data)
	}

	writeCatalogFixture(t, dir, "s8e.2xlarge.2")
	if err := handler.ReloadCatalog(); err != nil {
		t.Fatalf("second reload: %v", err)
	}
	if skus, _, _ = handler.currentCatalog(); len(skus) != 1 || skus[0].ID != "s8e.2xlarge.2" {
		t.Fatalf("reload did not swap the catalog: %+v", skus)
	}

	if err := os.WriteFile(filepath.Join(dir, "compute-task-catalog.json"), []byte(`[{"id":`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := handler.ReloadCatalog(); err == nil {
		t.Fatal("a truncated catalog must be rejected")
	}
	if skus, _, _ = handler.currentCatalog(); len(skus) != 1 || skus[0].ID != "s8e.2xlarge.2" {
		t.Fatalf("a rejected reload must keep the previous catalog: %+v", skus)
	}
}

func TestComputeTaskHandlerWithoutCatalogPathKeepsDirectFields(t *testing.T) {
	handler := &ComputeTaskHandler{catalog: []computeTaskSKU{{ID: "c8e.large.2", LogicalCPUs: 2, MemoryMiB: 3400}}}
	skus, _, _ := handler.currentCatalog()
	if len(skus) != 1 || skus[0].ID != "c8e.large.2" {
		t.Fatalf("directly built handler must keep its catalog: %+v", skus)
	}
	if err := handler.ReloadCatalog(); err == nil {
		t.Fatal("a handler without a catalog path cannot reload")
	}
}
