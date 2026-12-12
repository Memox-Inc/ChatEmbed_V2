import { readTicket } from './riley-ticket';
import type { BookingFrame } from './booking';
import type { ChatEmbedConfig, VisitorInfo } from '../config/types';
import { collectBrowserMetadata } from './browser-metadata';

export type MessageHandler = (data: WsMessageData) => void;

export interface WsMessageData extends BookingFrame {
  room_name?: string;
  message_type?: string;
  sender_type?: string;
  sender?: string | { name?: string };
  content?: string;
  message?: string;
  message_id?: string;
  is_complete?: boolean;
  created_at?: string;
  sender_name?: string;
  // MMX-551: signed R2 / S3 URL for the sales rep's profile photo,
  // shipped on handover_message and post-handover text frames. Empty
  // string = no photo set, fall back to the default avatar icon.
  sender_photo_url?: string;
  assigned_user_name?: string;
  assigned_user_email?: string;
}

export class WebSocketManager {
  private socket: WebSocket | null = null;
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private _connected = false;
  private config: ChatEmbedConfig;
  private onMessage: MessageHandler;
  private lastVisitorInfo: VisitorInfo | null = null;
  private lastChatID: string | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private intentionallyClosed = false;

  get connected(): boolean {
    return this._connected;
  }

  get readyState(): number | undefined {
    // Hold greeting and visitor text until the optional start frame is sent.
    return this.socket && !this._connected ? WebSocket.CONNECTING : this.socket?.readyState;
  }

  constructor(config: ChatEmbedConfig, onMessage: MessageHandler, private onDisconnect?: () => void) {
    this.config = config;
    this.onMessage = onMessage;
  }

  connect(visitorInfo: VisitorInfo | null, chatID: string): void {
    if (this._connected || this.socket) return;
    this.lastVisitorInfo = visitorInfo;
    this.lastChatID = chatID;
    this.intentionallyClosed = false;

    const browserMetadata = collectBrowserMetadata();
    const socketUrl = this.config.socketUrl + '/ws/app/';
    const agentParam = this.config.agent_id ? `&agent_id=${this.config.agent_id}` : '';
    // MMX-1373: `room_name` lets the server tell a *reloading* visitor that they
    // are still waiting on a rep. Without it the backend has no idea which room
    // this socket belongs to at connect time — the session row is only created
    // on the first message — so the status strip would vanish on every reload.
    const roomParam = chatID ? `&room_name=${encodeURIComponent(chatID)}` : '';
    const wsUrl = `${socketUrl}${this.config.org_id}/?visitor_info=${encodeURIComponent(JSON.stringify(visitorInfo))}&browser_metadata=${encodeURIComponent(JSON.stringify(browserMetadata))}${agentParam}${roomParam}`;

    try {
      const socket = this.socket = new WebSocket(wsUrl);

      socket.onopen = async () => {
        const get = this.config.getRileyTicket;
        const ticket = get && await readTicket(get);
        if (this.socket !== socket) return;
        if (ticket) this.send({ type: 'riley_start', riley_ticket: ticket });
        this._connected = true;
        this.reconnectAttempts = 0;
        this.startHeartbeat();
      };

      socket.onmessage = (event: MessageEvent) => {
        if (this.socket !== socket) return;
        try {
          const data = JSON.parse(event.data) as WsMessageData;
          this.onMessage(data);
        } catch {
          console.error('Failed to parse WS message');
        }
      };

      socket.onclose = () => {
        if (this.socket !== socket) return;
        this.cleanup();
        if (!this.intentionallyClosed) {
          this.tryReconnect();
        }
      };

      socket.onerror = (error: Event) => {
        // The close event that follows owns cleanup and reconnect.
        console.error('WebSocket error:', error);
      };
    } catch (error) {
      console.error('Failed to create WebSocket connection:', error);
      this.cleanup();
    }
  }

  send(data: Record<string, unknown>): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(data));
    }
  }

  close(): void {
    this.intentionallyClosed = true;
    this.socket?.close();
    this.cleanup();
  }

  private tryReconnect(): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) return;
    if (!this.lastVisitorInfo || !this.lastChatID) return;
    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), 10000);
    setTimeout(() => {
      if (!this._connected && !this.intentionallyClosed) {
        this.connect(this.lastVisitorInfo, this.lastChatID!);
      }
    }, delay);
  }

  private cleanup(): void {
    this.onDisconnect?.();
    this._connected = false;
    this.socket = null;
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  private startHeartbeat(): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    const heartbeatMessage = {
      message_type: 'heartbeat',
      timestamp: Date.now(),
    };
    this.heartbeatInterval = setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify(heartbeatMessage));
      } else {
        if (this.heartbeatInterval) {
          clearInterval(this.heartbeatInterval);
          this.heartbeatInterval = null;
        }
      }
    }, 2500);
  }
}
