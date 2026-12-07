// Package server - Cats Company WebSocket client read/write pumps and message dispatch.
package server

import (
	"encoding/json"
	"log"
	"time"

	"github.com/gorilla/websocket"

	"github.com/openchat/openchat/server/store/types"
)

const (
	writeWait               = 10 * time.Second
	pongWait                = 60 * time.Second
	pingPeriod              = (pongWait * 9) / 10
	maxMessageSize          = 65536
	runtimeRouteTouchWindow = 10 * time.Second
)

// SendToUser sends a server message to a specific user if online.
func (h *Hub) SendToUser(uid int64, msg *ServerMessage) {
	h.SendToUserExcept(uid, msg, nil)
}

// sendRawToUser delivers pre-marshaled JSON bytes to all messaging connections of a user.
func (h *Hub) sendRawToUser(uid int64, data []byte) {
	clients := h.getClients(uid)
	for _, client := range clients {
		if client.deviceConnector != nil {
			continue
		}
		h.sendRawToClient(client, data)
	}
}

// SendToUserExcept sends a server message to all of a user's connections except one.
func (h *Hub) SendToUserExcept(uid int64, msg *ServerMessage, exclude *Client) {
	h.sendToUserExceptConfirmed(uid, msg, exclude)
}

// sendToUserExceptConfirmed returns how many live messaging connections
// accepted the message into their bounded WebSocket send queue.
func (h *Hub) sendToUserExceptConfirmed(uid int64, msg *ServerMessage, exclude *Client) int {
	clients := h.getClients(uid)
	if len(clients) == 0 {
		return 0
	}

	data, err := json.Marshal(msg)
	if err != nil {
		log.Printf("marshal error: %v", err)
		return 0
	}

	delivered := 0
	for _, client := range clients {
		if client == exclude {
			continue
		}
		if client.deviceConnector != nil {
			continue
		}
		if h.sendRawToClient(client, data) {
			delivered++
		}
	}
	return delivered
}

// SendToClient sends a server message to a specific connection.
func (h *Hub) SendToClient(client *Client, msg *ServerMessage) {
	if client == nil {
		return
	}

	data, err := json.Marshal(msg)
	if err != nil {
		log.Printf("marshal error: %v", err)
		return
	}

	h.sendRawToClient(client, data)
}

func (h *Hub) sendRawToClient(client *Client, data []byte) bool {
	if client == nil {
		return false
	}
	if client.trySend(data) {
		return true
	}
	h.disconnectClient(client, "send buffer full")
	return false
}

func (h *Hub) disconnectClient(client *Client, reason string) {
	removed, lastConn, remaining, onlineUsers := h.removeClient(client)
	client.closeSend()
	if client.conn != nil {
		_ = client.conn.Close()
	}

	if !removed {
		return
	}

	h.cancelThinToolRPCRequestsByRequesterRoute(h.clientRoute(client))
	h.releaseBotBodyLease(client)
	h.clearClientRuntimeRoute(client)
	h.unbindDeviceClient(client)
	if reason == "" {
		log.Printf("client disconnected: uid=%d (devices: %d, online users: %d)", client.uid, remaining, onlineUsers)
	} else {
		log.Printf("client disconnected: uid=%d (%s, devices: %d, online users: %d)", client.uid, reason, remaining, onlineUsers)
	}
	if lastConn {
		h.enqueuePresence(client.uid, "off")
	}
}

func (h *Hub) getClients(uid int64) []*Client {
	h.mu.RLock()
	defer h.mu.RUnlock()

	clients := h.clients[uid]
	if len(clients) == 0 {
		return nil
	}

	out := make([]*Client, 0, len(clients))
	for client := range clients {
		out = append(out, client)
	}
	return out
}

// IsOnline checks if a user is currently connected.
func (h *Hub) IsOnline(uid int64) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return hasMessagingClient(h.clients[uid])
}

func (c *Client) trySend(message []byte) bool {
	c.sendMu.RLock()
	defer c.sendMu.RUnlock()

	if c.sendClosed {
		return false
	}

	select {
	case c.send <- message:
		return true
	default:
		return false
	}
}

func (c *Client) closeSend() {
	c.sendMu.Lock()
	defer c.sendMu.Unlock()

	if c.sendClosed {
		return
	}
	close(c.send)
	c.sendClosed = true
}

// ReadPump pumps messages from the WebSocket connection to the hub.
func (c *Client) ReadPump(handler func(client *Client, msg *ClientMessage)) {
	defer func() {
		c.hub.unregister <- c
		c.conn.Close()
	}()

	c.conn.SetReadLimit(maxMessageSize)
	c.conn.SetReadDeadline(time.Now().Add(pongWait))
	c.conn.SetPongHandler(func(string) error {
		c.conn.SetReadDeadline(time.Now().Add(pongWait))
		c.touchRuntimeRoute()
		return nil
	})

	for {
		_, message, err := c.conn.ReadMessage()
		if err != nil {
			log.Printf("ws read closed: uid=%d addr=%s err=%v", c.uid, c.remoteAddr, err)
			break
		}

		var msg ClientMessage
		if err := json.Unmarshal(message, &msg); err != nil {
			log.Printf("unmarshal error: %v", err)
			continue
		}

		c.touchRuntimeRouteThrottled()
		handler(c, &msg)
	}
}

func (c *Client) touchRuntimeRouteThrottled() {
	if c == nil {
		return
	}
	now := time.Now().UnixNano()
	prev := c.lastRouteTouchUnix.Load()
	if prev > 0 && now-prev < int64(runtimeRouteTouchWindow) {
		return
	}
	if c.lastRouteTouchUnix.CompareAndSwap(prev, now) {
		c.touchRuntimeRoute()
	}
}

func (c *Client) touchRuntimeRoute() {
	if c != nil && c.hub != nil {
		c.hub.bindClientRuntimeRoute(c)
	}
	c.touchBotBodyLease()
	c.touchBoundDevice()
}

func (c *Client) touchBotBodyLease() {
	if c == nil || c.hub == nil || c.accountType != types.AccountBot {
		return
	}
	c.hub.renewBotBodyLease(c)
}

func (c *Client) touchBoundDevice() {
	if c == nil || c.hub == nil || c.hub.userDevices == nil || c.deviceOwnerUID <= 0 || c.deviceID == "" {
		return
	}
	c.hub.userDevices.touch(c.deviceOwnerUID, c.deviceID)
	if c.hub.sharedRuntime != nil {
		route := c.hub.clientRoute(c)
		now := nowForRoute(c.hub)
		route.ExpiresAt = now.Add(defaultUserDeviceTTL)
		c.hub.sharedRuntime.bindRuntimeRoute(route, now)
		c.hub.sharedRuntime.bindUserDeviceRoute(c.deviceOwnerUID, UserDevice{
			DeviceID:       c.deviceID,
			BodyID:         c.deviceBodyID,
			InstallationID: c.deviceInstallationID,
		}, route, now)
	}
}

// WritePump pumps messages from the hub to the WebSocket connection.
func (c *Client) WritePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		c.conn.Close()
	}()

	for {
		select {
		case message, ok := <-c.send:
			c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				c.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}

			w, err := c.conn.NextWriter(websocket.TextMessage)
			if err != nil {
				log.Printf("ws write next writer failed: uid=%d addr=%s err=%v", c.uid, c.remoteAddr, err)
				return
			}
			w.Write(message)

			if err := w.Close(); err != nil {
				log.Printf("ws write close failed: uid=%d addr=%s err=%v", c.uid, c.remoteAddr, err)
				return
			}

		case <-ticker.C:
			c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				log.Printf("ws ping failed: uid=%d addr=%s err=%v", c.uid, c.remoteAddr, err)
				return
			}
		}
	}
}
