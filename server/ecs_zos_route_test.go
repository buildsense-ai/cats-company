package server

import (
	"net/http"
	"testing"
	"time"
)

func TestECSZOSMachineGrants(t *testing.T) {
	const public = "huanan2.zos.ctyun.cn"
	const private = "huanan-2-internal.zos.ctyun.cn"
	const region = "cn-huanan-02"
	const pool = "200000002530"
	for _, c := range []struct {
		pool, provider     string
		nat                bool
		host, region, want string
	}{
		{pool, "", true, public, region, private},
		{pool, "ctyun", true, public, region, private},
		{pool, "aliyun", true, public, region, public},
		{pool, "ctyun", false, public, region, public},
		{"200000004421", "ctyun", true, public, region, public},
		{"", "", true, public, region, public},
		{pool, "ctyun", true, public, "other", public},
		{pool, "ctyun", true, "example.org", region, "example.org"},
	} {
		var h ECSRentalHandler
		h.cfg.Cloud.RegionID = c.pool
		m := ecsRentalMachine{Provider: c.provider}
		m.Price.SharedNAT = c.nat
		s, err := newZOSUploadStorage(zosUploadConfig{Endpoint: "https://" + c.host, Region: c.region, Bucket: "test-private", AccessKeyID: "test-id", SecretAccessKey: "test-key"})
		if err != nil {
			t.Fatal(err)
		}
		z := s.(*zosUploadStorage)
		for _, grant := range []struct{ method, header, value, signed string }{
			{http.MethodPut, "Content-Length", "42", "content-length;host"},
			{http.MethodGet, "Range", "bytes=0-41", "host;range"},
		} {
			u, err := z.ecsSigner(h.internalZOS(m)).PresignHeader(t.Context(), grant.method, z.bucket, "test/object", time.Minute, nil, http.Header{grant.header: {grant.value}})
			if err != nil || u.Scheme != "https" || u.Host != c.want || u.Query().Get("X-Amz-SignedHeaders") != grant.signed || u.Query().Get("X-Amz-Signature") == "" {
				t.Fatalf("unexpected %s grant for %+v", grant.method, c)
			}
		}
		if z.client.EndpointURL().Host != c.host || z.ecsSigner(false) != z.client {
			t.Fatal("public route changed")
		}
	}
}
