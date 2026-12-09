package ctyunrental

import (
	"context"
	"slices"
	"strings"
	"testing"
)

// A private-only machine has no EIP. Asking for one returned a provider error,
// so Gone never reported the machine as deleted and the rental stayed in
// releasing after the instance was already gone.
func TestGoneTreatsPrivateMachineAsGoneWithoutAnEip(t *testing.T) {
	var calls []string
	client := &Client{run: func(_ context.Context, args ...string) ([]byte, []byte, error) {
		calls = append(calls, strings.Join(args, " "))
		switch {
		case slices.Contains(args, "ListEcsInstances"):
			return []byte(`{"statusCode":"800","returnObj":{"results":[],"totalCount":0,"totalPage":0}}`), nil, nil
		case slices.Contains(args, "GetEbsInfo"):
			return []byte(`{"statusCode":"900","errorCode":"ebs.ebsInfo.notExists","message":"not found"}`), nil, nil
		}
		return nil, nil, nil
	}}
	machine := Machine{
		ID: "vm-private", Name: "cats-rent-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-01", ResourceID: "compute-private",
		Internal: true, Disks: []Disk{{ID: "sys"}},
	}
	gone, err := client.Gone(context.Background(), &machine)
	if err != nil || !gone {
		t.Fatalf("a deleted private machine must count as gone: gone=%t err=%v", gone, err)
	}
	for _, call := range calls {
		if strings.Contains(call, "ShowEip") {
			t.Fatalf("a private machine must not query an EIP: %s", call)
		}
	}
}

func TestGoneStillRequiresTheEipForPublicMachines(t *testing.T) {
	var calls []string
	client := &Client{run: func(_ context.Context, args ...string) ([]byte, []byte, error) {
		calls = append(calls, strings.Join(args, " "))
		switch {
		case slices.Contains(args, "ListEcsInstances"):
			return []byte(`{"statusCode":"800","returnObj":{"results":[],"totalCount":0,"totalPage":0}}`), nil, nil
		case slices.Contains(args, "ShowEip"):
			return []byte(`{"statusCode":"800","returnObj":{"id":"eip-1"}}`), nil, nil
		case slices.Contains(args, "GetEbsInfo"):
			return []byte(`{"statusCode":"900","errorCode":"ebs.ebsInfo.notExists","message":"not found"}`), nil, nil
		}
		return nil, nil, nil
	}}
	machine := Machine{
		ID: "vm-public", Name: "cats-rent-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-02", ResourceID: "compute-public",
		EIPID: "eip-1", Disks: []Disk{{ID: "sys"}},
	}
	gone, err := client.Gone(context.Background(), &machine)
	if err != nil {
		t.Fatalf("gone check failed: %v", err)
	}
	if gone {
		t.Fatal("a public machine with a live EIP must not count as gone")
	}
	queried := false
	for _, call := range calls {
		if strings.Contains(call, "ShowEip") {
			queried = true
		}
	}
	if !queried {
		t.Fatal("a public machine must still query its EIP")
	}
}
