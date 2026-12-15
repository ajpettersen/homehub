// The wall screen greeting's family name (lib/familyGreeting.ts).
import assert from "node:assert/strict";
import { familyGreetingName, sharedParentSurname, surnameFromHouseholdName } from "../src/lib/familyGreeting";

assert.equal(surnameFromHouseholdName("Pettersen Family"), "Pettersen");
assert.equal(surnameFromHouseholdName("The Pettersens"), "Pettersen");
assert.equal(surnameFromHouseholdName("the pettersen family"), "Pettersen");
assert.equal(surnameFromHouseholdName("The Joneses"), "Jones");
assert.equal(surnameFromHouseholdName("Jones Household"), "Jones");
assert.equal(surnameFromHouseholdName("Pettersen's Home"), "Pettersen");
assert.equal(surnameFromHouseholdName("McDonald Home"), "McDonald");
assert.equal(surnameFromHouseholdName("Smith-Jones Family"), "Smith-Jones");
assert.equal(surnameFromHouseholdName("HomeHub Household"), null, "a generic name names nobody");
assert.equal(surnameFromHouseholdName("Our Home"), null);
assert.equal(surnameFromHouseholdName("AJ and Emily"), null, "two names: not a surname");
assert.equal(surnameFromHouseholdName("Lake 🏡 House"), null);
assert.equal(surnameFromHouseholdName("<b>x</b> Family"), null, "only letters");
assert.equal(surnameFromHouseholdName(""), null);

assert.equal(sharedParentSurname(["AJ Pettersen", "Emily Pettersen"]), "Pettersen");
assert.equal(sharedParentSurname(["AJ Pettersen", "Emily"]), "Pettersen", "a parent with only a first name doesn't disagree");
assert.equal(sharedParentSurname(["AJ Pettersen", "Test Grandma"]), null, "two different last names: no guess");
assert.equal(sharedParentSurname(["AJ", "Emily"]), null);
assert.equal(sharedParentSurname([]), null);

assert.equal(familyGreetingName("HomeHub Household", ["AJ Pettersen", "Emily"]), "Pettersen");
assert.equal(familyGreetingName("The Pettersens", ["AJ Smith"]), "Pettersen", "the household's own name wins");
assert.equal(familyGreetingName("HomeHub Household", ["AJ", "Emily"]), null);
console.log("family greeting: ok");
