import type { Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";

/**
 * Settings for the wall screen: only a household admin's family account may
 * change them. Answers 403 and returns null otherwise.
 */
export function requireWallScreenAdmin(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can change the wall screen." });
    return null;
  }
  return scope;
}
