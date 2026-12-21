package softwarecloud

import (
	"context"
	"errors"
	"io"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/minio/minio-go/v7"
)

// Use the low-level operations so cancellation can never suppress the abort or
// make cleanup depend on listing (and potentially touching) unrelated uploads.
func (t *Target) multipart(ctx context.Context, key string, file io.ReaderAt, size int64) (err error) {
	id, err := t.initiate(ctx, key)
	if err != nil || id == "" {
		return failed(ctx, "initiate multipart upload")
	}
	defer func() {
		if err == nil {
			return
		}
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		if t.abort(cleanup, key, id) != nil {
			err = errors.Join(err, errors.New("softwarecloud: multipart abort failed"))
		}
	}()

	var zosParts []minio.CompletePart
	var ossParts []oss.UploadPart
	for offset := int64(0); offset < size; offset += partSize {
		if err := ctx.Err(); err != nil {
			return err
		}
		n := min(size-offset, partSize)
		body := io.NewSectionReader(file, offset, n)
		number := int(offset/partSize) + 1
		if t.zos != nil {
			part, err := t.zos.PutObjectPart(ctx, t.bucket, key, id, number, body, n,
				minio.PutObjectPartOptions{DisableContentSha256: true})
			if err != nil || part.ETag == "" {
				return failed(ctx, "upload part")
			}
			zosParts = append(zosParts, minio.CompletePart{PartNumber: number, ETag: part.ETag})
		} else {
			part, err := t.oss.UploadPart(ctx, &oss.UploadPartRequest{
				Bucket: &t.bucket, Key: &key, UploadId: &id, PartNumber: int32(number),
				Body: body, ContentLength: &n,
			})
			if err != nil || part.ETag == nil || *part.ETag == "" {
				return failed(ctx, "upload part")
			}
			ossParts = append(ossParts, oss.UploadPart{PartNumber: int32(number), ETag: part.ETag})
		}
	}
	if t.zos != nil {
		_, err = t.zos.CompleteMultipartUpload(ctx, t.bucket, key, id, zosParts, minio.PutObjectOptions{})
	} else {
		_, err = t.oss.CompleteMultipartUpload(ctx, &oss.CompleteMultipartUploadRequest{
			Bucket: &t.bucket, Key: &key, UploadId: &id, Acl: oss.ObjectACLPrivate,
			CompleteMultipartUpload: &oss.CompleteMultipartUpload{Parts: ossParts},
		})
	}
	if err != nil {
		return failed(ctx, "complete multipart upload")
	}
	return nil
}

func (t *Target) initiate(ctx context.Context, key string) (string, error) {
	if t.zos != nil {
		return t.zos.NewMultipartUpload(ctx, t.bucket, key, zosOptions())
	}
	res, err := t.oss.InitiateMultipartUpload(ctx, &oss.InitiateMultipartUploadRequest{
		Bucket: &t.bucket, Key: &key, ContentType: oss.Ptr("application/octet-stream"),
	})
	if err != nil || res.UploadId == nil {
		return "", err
	}
	return *res.UploadId, nil
}

func (t *Target) abort(ctx context.Context, key, id string) error {
	if t.zos != nil {
		return t.zos.AbortMultipartUpload(ctx, t.bucket, key, id)
	}
	_, err := t.oss.AbortMultipartUpload(ctx, &oss.AbortMultipartUploadRequest{
		Bucket: &t.bucket, Key: &key, UploadId: &id,
	})
	return err
}
