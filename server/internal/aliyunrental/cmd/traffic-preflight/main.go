// Command traffic-preflight verifies CloudMonitor access for an existing
// public ECS instance. It uses the rental service's configuration and identity
// without starting the service or changing the metering switch.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/openchat/openchat/server/internal/aliyunrental"
	"github.com/openchat/openchat/server/internal/rental"
)

func main() {
	id := flag.String("instance-id", "", "existing ECS instance with an instance-owned public IP")
	region := flag.String("region", "", "configured region of that instance")
	flag.Parse()
	if strings.TrimSpace(*id) == "" || *region == "" {
		flag.Usage()
		os.Exit(2)
	}
	f, err := os.Open(strings.TrimSpace(os.Getenv("CATSCOMPANY_ECS_RENTAL_CONFIG_FILE")))
	if err != nil {
		log.Fatal("cannot open rental configuration")
	}
	var config struct {
		Providers map[string]json.RawMessage `json:"providers"`
	}
	var cfg aliyunrental.Config
	err = json.NewDecoder(io.LimitReader(f, 64<<10)).Decode(&config)
	f.Close()
	if err != nil || json.Unmarshal(config.Providers["aliyun"], &cfg) != nil || (*region != cfg.RegionID && !slices.Contains(cfg.Regions, *region)) {
		log.Fatal("invalid Aliyun rental configuration or unconfigured region")
	}
	client, err := aliyunrental.New(cfg, strings.TrimSpace(os.Getenv("ALIYUN_ACCESS_KEY_ID")), strings.TrimSpace(os.Getenv("ALIYUN_ACCESS_KEY_SECRET")))
	if err != nil {
		log.Fatal("cannot initialize rental client")
	}
	m := rental.Machine{ID: *id, Region: *region, PublicIPAttached: true}
	now := time.Now().UTC().Truncate(time.Minute)
	if err := client.PreflightTraffic(context.Background(), m, now.Add(-6*time.Minute), now); err != nil {
		log.Fatalf("CloudMonitor preflight failed (code=%s), check metric definition, read access and five continuous published minutes", aliyunrental.ErrorCode(err))
	}
	fmt.Printf("CloudMonitor read-only preflight passed for five complete minutes. enable_traffic_metering=%t (unchanged)\n", client.TrafficMeteringEnabled())
}
