package server

import (
	"context"
	"log"
	"regexp"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
)

var taskInputKey = regexp.MustCompile(`^catsco-task-input/v1/[1-9][0-9]*/[a-f0-9]{32}$`)

func (h *ECSRentalHandler) RunTaskInputCleanup(ctx context.Context) {
	z, ok := h.jobStorage.(*zosUploadStorage)
	if !ok || !z.directJobs() {
		return
	}
	tick := time.NewTicker(time.Hour)
	defer tick.Stop()
	for ctx.Err() == nil {
		scan, cancel := context.WithTimeout(ctx, 5*time.Minute)
		if !z.sweepTaskInputs(scan, time.Now()) {
			log.Print("task input cleanup incomplete")
		}
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// Sweep even orphaned uploads (e.g. a crash before writing the manifest).
// Check the returned keys independently of the requested prefix.
func (z *zosUploadStorage) sweepTaskInputs(ctx context.Context, now time.Time) bool {
	core := minio.Core{Client: z.client}
	ok := true
	var key, id string
	for {
		page, err := core.ListMultipartUploads(ctx, z.bucket, taskInputPrefix, key, id, "", 1000)
		if err != nil {
			ok = false
			break
		}
		for _, u := range page.Uploads {
			if taskInputKey.MatchString(u.Key) && u.UploadID != "" && !u.Initiated.IsZero() && now.Sub(u.Initiated) >= taskInputTTL {
				if core.AbortMultipartUpload(ctx, z.bucket, u.Key, u.UploadID) != nil {
					ok = false
				}
			}
		}
		if !page.IsTruncated {
			break
		}
		if page.NextKeyMarker == key && page.NextUploadIDMarker == id {
			ok = false
			break
		}
		key, id = page.NextKeyMarker, page.NextUploadIDMarker
	}
	for obj := range z.client.ListObjects(ctx, z.bucket, minio.ListObjectsOptions{Prefix: taskInputPrefix, Recursive: true}) {
		if obj.Err != nil {
			return false
		}
		base := strings.TrimSuffix(obj.Key, ".json")
		if !taskInputKey.MatchString(base) || obj.LastModified.IsZero() || now.Sub(obj.LastModified) < taskInputTTL {
			continue
		}
		// The object may have been completed much later than the manifest.
		if base != obj.Key && z.client.RemoveObject(ctx, z.bucket, base, minio.RemoveObjectOptions{}) != nil {
			ok = false
			continue
		}
		if z.client.RemoveObject(ctx, z.bucket, obj.Key, minio.RemoveObjectOptions{}) != nil {
			ok = false
		}
	}
	return ok && ctx.Err() == nil
}
