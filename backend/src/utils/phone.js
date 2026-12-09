/**
 * Normalize Indian mobile numbers to 91XXXXXXXXXX when 10-digit or +91/0-prefixed.
 * Returns empty string if input has fewer than 10 digits.
 */
function normalizePhone(rawPhone) {
  if (rawPhone === null || rawPhone === undefined) return '';
  const digits = String(rawPhone).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  if (digits.length > 12 && digits.startsWith('91')) return digits.slice(0, 12);
  return digits;
}

/**
 * Strip 91 country prefix for display when 12 digits starting with 91.
 */
function displayPhone(phone) {
  const norm = normalizePhone(phone);
  if (norm.length === 12 && norm.startsWith('91')) return norm.slice(2);
  return norm || String(phone || '').trim();
}

module.exports = {
  normalizePhone,
  displayPhone,
};
