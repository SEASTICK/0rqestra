import fs from "node:fs";
import path from "node:path";
import type { ChatEvent } from "./providers/types";

export interface NotificationSettings { replies: boolean; supported: boolean }
export interface NotificationHost {
  supported(): boolean;
  focused(): boolean;
  show(): void;
}

// Inställningen hör till datorn. Meddelandetext skickas aldrig till operativsystemets notiser.
export class ReplyNotifications {
  private replies = true;
  constructor(private readonly file: string, private readonly host: NotificationHost) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { replies?: unknown };
      if (typeof saved.replies === "boolean") this.replies = saved.replies;
    } catch { /* Första starten använder standardinställningen. */ }
  }

  settings(): NotificationSettings { return { replies: this.replies, supported: this.host.supported() }; }

  save(value: unknown): NotificationSettings {
    if (typeof value !== "boolean") throw new Error("Invalid notification setting.");
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ replies: value }), { mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } finally { fs.rmSync(temporary, { force: true }); }
    this.replies = value;
    return this.settings();
  }

  // En observerare per verkligt chattsvar; stopp, fel och dubbla sluthändelser ger inga extra notiser.
  watch(): (event: ChatEvent) => void {
    let ended = false;
    return event => {
      if (ended || !["completed", "cancelled", "failed"].includes(event.type)) return;
      ended = true;
      if (event.type !== "completed" || !event.text.trim() || !this.replies || !this.host.supported() || this.host.focused()) return;
      try { this.host.show(); } catch { /* Ett notisfel får inte förstöra svaret. */ }
    };
  }
}
