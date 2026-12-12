// Turns a pasted list or a contact card file (.vcf) into people to add.
// Everything happens in the browser; only the rows a parent keeps are sent.

export interface ImportedContact {
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
}

const PHONE = /(\+?\(?\d[\d\s().-]{5,}\d)(\s*(?:x|ext\.?)\s*\d+)?/i;
const EMAIL = /[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+/;

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** "Jane Smith, 612-555-0101", "Jane Smith (612) 555 0101", tab-separated spreadsheet rows… one person per line. */
export function parsePastedContacts(text: string): ImportedContact[] {
  const result: ImportedContact[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    const email = line.match(EMAIL)?.[0] ?? null;
    if (email) line = line.replace(email, " ");
    const phoneMatch = line.match(PHONE);
    const digits = phoneMatch ? phoneMatch[1].replace(/\D/g, "") : "";
    const phone = phoneMatch && digits.length >= 7 ? clean(phoneMatch[0]) : null;
    if (phone && phoneMatch) line = line.replace(phoneMatch[0], " ");
    // What's left is the name, minus separators and labels like "cell:".
    const name = clean(line
      .replace(/\b(cell|mobile|home|work|phone|tel|email)\s*:?/gi, " ")
      .replace(/[\t,;|]+/g, " ")
      .replace(/\s[-–—:]+(\s|$)/g, " ")
      .replace(/^[-–—:•*\d.)\s]+(?=\D)/, "")
      .replace(/[-–—:]+$/, ""))
      .slice(0, 120);
    if (!name) continue;
    result.push({ name, phone, email, address: null });
  }
  return result;
}

/** Undo vCard escaping (\, \; \n). */
function unescapeVcard(value: string): string {
  return value.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
}

/** Contacts from a .vcf file (one or many cards), as phones and Contacts apps export them. */
export function parseVcards(text: string): ImportedContact[] {
  // Unfold: a line starting with a space or tab continues the one before.
  const lines = text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const result: ImportedContact[] = [];
  let card: { fn: string | null; n: string | null; tels: Array<{ value: string; preferred: boolean }>; email: string | null; adr: string | null } | null = null;
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (upper.startsWith("BEGIN:VCARD")) { card = { fn: null, n: null, tels: [], email: null, adr: null }; continue; }
    if (upper.startsWith("END:VCARD")) {
      if (card) {
        let name = card.fn?.trim() ?? "";
        if (!name && card.n) {
          const [family = "", given = ""] = card.n.split(";");
          name = clean(`${given} ${family}`);
        }
        if (name) {
          const tel = card.tels.find(t => t.preferred) ?? card.tels.find(t => /cell|mobile|iphone/i.test(t.value)) ?? card.tels[0];
          result.push({ name: name.slice(0, 120), phone: tel ? clean(tel.value.replace(/^tel:/i, "")).slice(0, 40) : null, email: card.email, address: card.adr });
        }
      }
      card = null;
      continue;
    }
    if (!card) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    // "item1.TEL;type=CELL;type=pref" → property TEL with its parameters.
    const head = line.slice(0, colon).replace(/^item\d+\./i, "");
    const value = line.slice(colon + 1);
    const [property, ...params] = head.split(";");
    const prop = property.toUpperCase();
    if (/ENCODING=QUOTED-PRINTABLE/i.test(head)) continue;
    if (prop === "FN") card.fn = unescapeVcard(value);
    else if (prop === "N") card.n = unescapeVcard(value);
    else if (prop === "TEL" && value.trim()) {
      card.tels.push({ value: value.trim(), preferred: params.some(p => /pref/i.test(p)) });
    } else if (prop === "EMAIL" && !card.email && value.trim()) card.email = value.trim().slice(0, 254);
    else if (prop === "ADR" && !card.adr) {
      // ADR: PO box;extended;street;city;region;postal code;country
      const [, ext = "", street = "", city = "", region = "", postal = ""] = value.split(";").map(unescapeVcard);
      const address = clean([clean(`${street} ${ext}`), city, clean(`${region} ${postal}`)].filter(Boolean).join(", "));
      card.adr = address ? address.slice(0, 300) : null;
    }
  }
  return result;
}

/** Either kind of text: a .vcf's contents, or a pasted list. */
export function parseContacts(text: string): ImportedContact[] {
  return /BEGIN:VCARD/i.test(text) ? parseVcards(text) : parsePastedContacts(text);
}
