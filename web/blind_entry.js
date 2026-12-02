/* Blind dose entry (RD5 automation-bias fix). Pure logic, no DOM: used by web/reader.js and tested in Node.
 * The nurse's dose box starts EMPTY and is never pre-filled with the AI read. judge() compares what the nurse typed
 * with what the model read: equal -> commit as confirmed; different -> warn first, then commit both values to the audit. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.BlindEntry = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  var UNITS = ["mg", "mcg", "g", "units", "meq", "ml"];
  function fmt(x) { return String(parseFloat(Number(x).toPrecision(12))); }
  function describe(dose, unit) { return fmt(dose) + " " + unit; }
  function emptyEntry() { return { dose: "", unit: "" }; }
  // read: {dose: number, unit: string} from the model. entry: {dose: string, unit: string} typed by the nurse.
  function judge(read, entry) {
    var raw = String(entry.dose === undefined || entry.dose === null ? "" : entry.dose).trim(), unit = String(entry.unit || "").trim().toLowerCase();
    if (raw === "" || unit === "") return { state: "incomplete", message: "Type the dose you see on the paper and choose its unit." };
    var dose = Number(raw);
    if (!isFinite(dose) || dose <= 0) return { state: "invalid", message: "The dose must be a number above zero." };
    if (UNITS.indexOf(unit) < 0) return { state: "invalid", message: "Choose one of the listed units." };
    var out = { dose: dose, unit: unit, entered: describe(dose, unit), read: describe(read.dose, read.unit) };
    if (dose === Number(read.dose) && unit === String(read.unit).toLowerCase()) { out.state = "match"; out.message = ""; return out; }
    out.state = "mismatch";
    out.message = "Your entry (" + out.entered + ") differs from the AI read (" + out.read + "). Check the photo again.";
    return out;
  }
  return { UNITS: UNITS, emptyEntry: emptyEntry, judge: judge, describe: describe };
});
