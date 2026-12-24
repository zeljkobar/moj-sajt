'use strict';

// A single mailbox only. Do not let Nodemailer interpret a list or a display name.
function mailbox(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) return null;
  const address = value.trim();
  if (address.length > 254 || !/^[^\s@<>,;:"\\()[\]]+@[^\s@<>,;:"\\()[\]]+\.[^\s@<>,;:"\\()[\]]+$/u.test(address)) return null;
  return address;
}

function header(value, max = 255) {
  return typeof value === 'string' && value.length <= max &&
    value.trim().length > 0 && !/[\x00-\x1f\x7f\u2028\u2029]/.test(value);
}

function senderAllowed(address) {
  const aliases = [process.env.EMAIL_USER];
  for (const suffix of ['', '_MOJRADNIK']) {
    for (const key of ['ADMIN', 'SUPPORT', 'INVOICES']) aliases.push(process.env['EMAIL_' + key + suffix]);
  }
  return !!mailbox(address) && (aliases.includes(address) ||
    /^(admin|podrska|fakture)@(summasummarum|mojradnik)\.me$/i.test(address));
}

function html(value) {
  return String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function templateFile(name) {
  return typeof name === 'string' && /^[a-z0-9_-][a-z0-9._-]{0,120}\.html$/i.test(name);
}

module.exports = { mailbox, header, senderAllowed, html, templateFile };
