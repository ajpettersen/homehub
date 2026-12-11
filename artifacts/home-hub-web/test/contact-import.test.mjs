import assert from "node:assert/strict";
import { parseContacts, parsePastedContacts, parseVcards } from "../src/lib/contactImport.ts";

const pasted = parsePastedContacts([
  "Jane Smith, 612-555-0101",
  "Bob & Sue Larson (612) 555 0102",
  "Tom Nguyen\t+1 612.555.0103",
  "1. Kelly O'Brien - cell: 612-555-0104 ext 2",
  "Pat Lee pat@example.com",
  "",
  "   ",
  "612-555-0199",
].join("\n"));
assert.deepEqual(pasted.map(p => [p.name, p.phone, p.email]), [
  ["Jane Smith", "612-555-0101", null],
  ["Bob & Sue Larson", "(612) 555 0102", null],
  ["Tom Nguyen", "+1 612.555.0103", null],
  ["Kelly O'Brien", "612-555-0104 ext 2", null],
  ["Pat Lee", null, "pat@example.com"],
]);

const vcf = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "N:Smith;Jane;;;",
  "FN:Jane Smith",
  "TEL;type=HOME:612-555-0001",
  "item1.TEL;type=CELL;type=pref:(612) 555-0101",
  "EMAIL;type=INTERNET:jane@example.com",
  "ADR;type=HOME:;;123 Elm St;Minneapolis;MN;55401;USA",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "N:Larson;Bob;;;",
  "TEL;TYPE=CELL:612-555-0102",
  "NOTE:long note that is fol",
  " ded onto two lines",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "END:VCARD",
].join("\r\n");
assert.deepEqual(parseVcards(vcf), [
  { name: "Jane Smith", phone: "(612) 555-0101", email: "jane@example.com", address: "123 Elm St, Minneapolis, MN 55401" },
  { name: "Bob Larson", phone: "612-555-0102", email: null, address: null },
]);
assert.equal(parseContacts(vcf).length, 2);
assert.equal(parseContacts("Jane Smith, 612-555-0101").length, 1);

console.log("contact import tests passed");
