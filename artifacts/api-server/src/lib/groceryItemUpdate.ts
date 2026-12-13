/**
 * What PUT /grocery-items/:id accepts. Each field is optional; one that is
 * sent must have the right type, so a bad body is a 400 rather than a
 * database error (500).
 */
export function checkGroceryItemUpdate(body: unknown): string | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return "Send the item's changes as an object";
  const { name, quantity, category, checked, storeId } = body as Record<string, unknown>;
  if (name !== undefined && (typeof name !== "string" || !name.trim())) return "name must be some text";
  if (quantity !== undefined && quantity !== null && typeof quantity !== "string") return "quantity must be text or null";
  if (category !== undefined && category !== null && typeof category !== "string") return "category must be text or null";
  if (checked !== undefined && typeof checked !== "boolean") return "checked must be true or false";
  if (storeId !== undefined && storeId !== null && typeof storeId !== "string" && typeof storeId !== "number") return "storeId must be a valid id";
  return null;
}
