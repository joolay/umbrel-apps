"use strict";
// The practice's way of writing a name (owner, 18/12/2026): the first letter of every name, middle name and surname is a capital and the rest is lower case.
// A new capital also starts after a hyphen, apostrophe, full stop or ^ (Smith-Jones, O'Brien, J.P., DICOM's Family^Given), because those start a new name.
// Strictly that rule: McDonald becomes Mcdonald and "van der Merwe" becomes "Van Der Merwe". The roman numerals II, III and IV after a name are left alone.
// The same file is in BDS Database and DICOM Server (and so DS Viewer): change one, change the other.
const tidy = s => String(s == null ? "" : s).replace(/[\p{L}\p{M}]+/gu, w => /^(II|III|IV)$/.test(w) ? w : (w.charAt(0).toLocaleUpperCase() + w.slice(1).toLocaleLowerCase()).replace(/i\u0307/g, "i"));
module.exports = tidy; module.exports.tidy = tidy; module.exports.isTidy = s => tidy(s) === String(s == null ? "" : s);
