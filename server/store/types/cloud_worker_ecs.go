package types

import "time"

// Provider facts are distinct from the paid package's requested window.
type ECSRenewal struct {
	Policy   string     `json:"ecs_renewal_policy,omitempty"`
	Expires  *time.Time `json:"provider_expires_at,omitempty"`
	Checked  *time.Time `json:"provider_checked_at,omitempty"`
	Auto     *bool      `json:"provider_auto_renew,omitempty"`
	Warning  string     `json:"renewal_warning,omitempty"`
	Target   *time.Time `json:"-"`
	Pending  *time.Time `json:"-"`
	Instance string     `json:"-"`
	Forced   bool       `json:"-"`
}

type ECSProbe struct {
	Expires  time.Time `json:"expires_at"`
	Auto     *bool     `json:"auto_renew"`
	Instance string    `json:"instance_id"`
}
