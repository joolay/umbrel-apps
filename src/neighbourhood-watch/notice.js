// The POPIA welcome notice (section 18 of the Protection of Personal Information Act 4 of 2013).
// Its version is a hash of the text: if the responsible party or the sharing distance changes, everyone is asked to agree again.
"use strict";
const crypto = require("crypto");

function notice(settings) {
  const p = settings.party;
  const sections = [
    ["Who is responsible", `${p.name}, the master administrator. Contact: ${p.contact}.`],
    ["What is collected", "Your name, email, phone number, property, unit or flat number for an apartment, dwelling type, owner, tenant or employee, whether an owner lives there, rents it out or it is not residential, and the dates you moved in or left. Also that you agreed to this notice, who verified or invited you, reports you send and reports of wrong details about you."],
    ["Why", "So neighbours on and around Windmill Road can know and contact each other about safety and neighbourhood matters. Never for marketing, never sold."],
    ["Who can see it", `The administrator manages accounts and has access to them. Verified neighbours within your chosen distance (100 m, adjustable from 10 to 500 m) see your name, property, dates, phone and email; once you have left, not your phone or email. Street Admins see your name, property and account status, and your contact details only if you are within your chosen distance of them or you allow it. While you await verification, nearby neighbours and Street Admins see your name, property and move-in date. All account holders see the names of the administrators. A verified owner sees the names of others registered at their house or unit, may remove or block tenants and employees from it, and may offer one of them a spouse link as joint owner, or the ownership. Neither takes effect unless accepted. Anyone holding an invitation link sees the sender's name and the property.`],
    ["Armed response number", "Optional and stored encrypted. A verified neighbour sees it only on asking in order to report suspicious activity at your property. This flashes an alert on your property for one hour or until you clear it, and shows you who asked and when. If you raise such an alert, every verified user sees your name, address and the time on it. That record is kept 90 days, even if they delete their account; deleting yours erases it."],
    ["Outages", "If you mark a water, power or internet outage, all verified users see it on your property, with your name and address, for 6 hours or until it is reset."],
    ["Incident reports", "If you report an incident, all verified users see what, where and when, your note, your name and your address for 7 days. You or the administrator can remove it. It is kept at most 90 days, and deleting your account erases it."],
    ["Reports", "Reports go to the master administrator and the Street Admin you choose, not to the person reported unless that is the master administrator. Abuse of power reports are kept until the master administrator deletes them, or you delete your account."],
    ["Is it compulsory", "No, and no law requires it. But without your name, email, phone number and property you cannot use the app."],
    ["Where it is kept", "Encrypted on the master administrator's own server, so whoever controls that server could read it. Your account details are not sent elsewhere. A tunnel service may carry your connection. OpenStreetMap and eThekwini Municipality supply the maps and see your internet address, the app's address and the area viewed. \"Search OpenStreetMap\" sends the typed words to the OpenStreetMap Foundation outside South Africa. \"Detect my location\" sends your position to this server once and does not store it."],
    ["How long", "Until your account is deleted. Deleting it yourself also erases reports by or about you. If you are blocked, your name, email, phone, property, the date and who blocked you stay on a blocklist, seen only by the master administrator, until the block is lifted; new accounts are checked against it. If an owner blocks you from their house, your name and a coded form of your email and phone are kept until an owner there or the master administrator unblocks you, even if you delete your account. Server backups keep copies until replaced."],
    ["Your rights", "At no cost you may see, download, correct or delete your information, withdraw agreement or object. Use Settings or contact the master administrator, which blocked users can also do to report abuse. You may complain to the Information Regulator."],
    ["Your promise", "Use neighbours' details only for neighbourhood contact and safety. Do not copy, publish or share them without permission."]
  ];
  const version = crypto.createHash("sha256").update(JSON.stringify(sections)).digest("hex").slice(0, 16);
  return { version, sections };
}
module.exports = notice;
