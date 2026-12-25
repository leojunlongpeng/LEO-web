/* ============================================================================
   LEO FIT · Photorealistic Studio Cutout Renderer
   Separates body garment layer from real head layer (soft mid-neck mask) so
   S/M/L/XL fit scaling NEVER distorts LEO's head or creates collar seams.
   Hand protection layers only mount when a color-tone filter is active.
   ============================================================================ */
'use strict';

window.LEO_RENDERER = (() => {
  function renderModelPhotoHTML(item, swatchIndex = 0) {
    if (!item) return '';
    const sw = item.swatches[Math.max(0, Math.min(item.swatches.length - 1, swatchIndex))];
    const filter = sw?.filter || 'none';
    const hasFilter = filter !== 'none';
    const bodyStyle = hasFilter ? ` style="filter:${filter}"` : '';
    const handLayers = hasFilter
      ? `<img class="vf-photo-hand-l" src="${item.modelImg}" alt="" aria-hidden="true" draggable="false" />
         <img class="vf-photo-hand-r" src="${item.modelImg}" alt="" aria-hidden="true" draggable="false" />`
      : '';
    return `
      <img class="vf-photo-full" src="${item.modelImg}" alt="${item.name}"${bodyStyle} draggable="false" />
      <img class="vf-photo-head" src="${item.modelImg}" alt="" aria-hidden="true" draggable="false" />
      ${handLayers}
    `;
  }

  function renderCardPhotoHTML(item, swatchIndex = 0) {
    if (!item) return '';
    const sw = item.swatches[Math.max(0, Math.min(item.swatches.length - 1, swatchIndex))];
    const filter = sw?.filter || 'none';
    const hasFilter = filter !== 'none';
    if (!hasFilter) {
      return `<img class="vf-card-photo" src="${item.cardImg}" alt="${item.name}" draggable="false" />`;
    }
    return `
      <img class="vf-card-photo" src="${item.cardImg}" alt="${item.name}" style="filter:${filter}" draggable="false" />
      <img class="vf-card-photo vf-card-head" src="${item.cardImg}" alt="" aria-hidden="true" draggable="false" />
    `;
  }

  return { renderModelPhotoHTML, renderCardPhotoHTML };
})();
