function round2(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Resolve GST rate in priority order:
 * 1) Global GST disabled => 0
 * 2) Estimated bill => 0
 * 3) Per-product override (when not null/undefined)
 * 4) Product type price slab rule (if slab_enabled)
 * 5) Product type default_gst_pct
 */
function resolveGstRate({
  gstEnabled = true,
  billType = 'gst',
  productGstOverride = null,
  productType = {},
  unitDiscountedPrice = 0,
}) {
  if (!gstEnabled || billType === 'estimate') {
    return 0;
  }
  if (
    productGstOverride !== null &&
    productGstOverride !== undefined &&
    productGstOverride !== '' &&
    Number.isFinite(Number(productGstOverride))
  ) {
    return round2(Number(productGstOverride));
  }
  if (Number(productType.slab_enabled) === 1) {
    const threshold = Number(productType.slab_threshold ?? 2500);
    const above = Number(productType.slab_above_gst ?? 18);
    const below = Number(productType.slab_below_gst ?? 5);
    return round2(Number(unitDiscountedPrice) > threshold ? above : below);
  }
  return round2(Number(productType.default_gst_pct ?? 0));
}

/**
 * Extract GST from a GST-inclusive discounted line amount.
 * billingState: 'local' (CGST + SGST) or 'interstate' (IGST)
 */
function calculateGstBreakdown({
  inclusiveAmount,
  gstRate,
  billingState = 'local',
  billType = 'gst',
  gstEnabled = true,
}) {
  const total = round2(inclusiveAmount);
  const rate =
    !gstEnabled || billType === 'estimate' ? 0 : round2(Number(gstRate || 0));

  if (rate <= 0 || total <= 0) {
    return {
      gstRate: rate,
      taxableValue: total,
      cgst: 0,
      sgst: 0,
      igst: 0,
      totalGst: 0,
    };
  }

  const taxableValue = round2(total / (1 + rate / 100));
  const totalGst = round2(total - taxableValue);

  if (billingState === 'interstate') {
    return {
      gstRate: rate,
      taxableValue,
      cgst: 0,
      sgst: 0,
      igst: totalGst,
      totalGst,
    };
  }

  const cgst = round2(totalGst / 2);
  const sgst = round2(totalGst - cgst);

  return {
    gstRate: rate,
    taxableValue,
    cgst,
    sgst,
    igst: 0,
    totalGst,
  };
}

module.exports = {
  round2,
  resolveGstRate,
  calculateGstBreakdown,
};
