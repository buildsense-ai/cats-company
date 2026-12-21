// Command software-sync is intentionally separate from the public API server.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/openchat/openchat/server/internal/softwarecache"
	"github.com/openchat/openchat/server/internal/softwarecloud"
)

func main() {
	path := flag.String("config", "", "trusted publisher policy JSON")
	apply := flag.Bool("apply", false, "perform uploads; default is a dry run")
	prune := flag.Bool("prune", false, "allow retirement and delayed deletion of cold managed copies")
	flag.Parse()
	data, err := os.ReadFile(*path)
	if err != nil || len(data) > 128<<10 || flag.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "invalid software sync configuration")
		os.Exit(2)
	}
	cfg, err := softwarecache.ParsePolicy(data)
	if err != nil {
		fmt.Fprintln(os.Stderr, "invalid software sync policy")
		os.Exit(2)
	}
	publisher := softwarecache.Publisher{Policy: cfg, Apply: *apply, Prune: *prune, Open: func(region, bucket string) (softwarecache.Target, error) { return softwarecloud.Open(region, bucket) }}
	ctx, cancel := context.WithTimeout(context.Background(), time.Hour)
	report, err := publisher.Run(ctx, time.Now().UTC())
	cancel()
	json.NewEncoder(os.Stdout).Encode(report)
	if err != nil {
		fmt.Fprintln(os.Stderr, "software sync incomplete; check configuration and regional availability")
		os.Exit(1)
	}
}
