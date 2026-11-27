/**
 * 在 1688 详情页上下文执行的采集脚本。
 *
 * 由 `ouzan_extract_script` 返回给模型，模型用浏览器工具执行后把结果交给
 * `ouzan_collect`。脚本必须自包含：页面里没有插件模块，也不能 import。
 *
 * 返回值是精简后的归一化对象，避免把页面里的原始大对象带回模型上下文。
 */
export const PAGE_SCRIPT = `function () {
  var MAX_NODES = 20000, MAX_DEPTH = 10, MAX_STR = 120000, MAX_CHARS = 900000;
  var nodes = 0, chars = 0, truncated = false;

  function own(o, k) {
    try {
      var d = o && Object.getOwnPropertyDescriptor(o, k);
      return d && Object.prototype.hasOwnProperty.call(d, 'value') ? d.value : undefined;
    } catch (e) { return undefined; }
  }
  function at(o, path) {
    var cur = o;
    for (var i = 0; i < path.length; i++) {
      cur = own(cur, path[i]);
      if (cur === undefined || cur === null) return undefined;
    }
    return cur;
  }
  function text(v, max) {
    if (v === undefined || v === null) return '';
    return String(v).replace(/\\s+/g, ' ').trim().slice(0, max || 200);
  }
  function num(v) {
    var n = Number(String(v === undefined || v === null ? '' : v).replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? n : 0;
  }
  function absolute(u) {
    if (!u) return '';
    try { return new URL(String(u), location.origin).href; } catch (e) { return String(u); }
  }
  function isImage(u) {
    if (!u || String(u).indexOf('data:') === 0) return false;
    var L = String(u).toLowerCase();
    if (L.slice(-4) === '.svg' || L.indexOf('.gif') !== -1) return false;
    var bad = ['transparent', 'spacer', 'blank', '1x1', 'placeholder', 'avatar', 'logo', 'icon', '-tps-', 'gg_dtc', '-gg_'];
    for (var i = 0; i < bad.length; i++) if (L.indexOf(bad[i]) !== -1) return false;
    return true;
  }
  function imageUrl(v) {
    var raw = typeof v === 'string' ? v : (v && (v.fullPathImageURI || v.url || v.src || v.original || v.imgUrl || v.summImageURI)) || '';
    if (!raw) return '';
    var abs = absolute(raw);
    try {
      var p = new URL(abs);
      if (p.protocol !== 'https:' && p.protocol !== 'http:') return '';
      if (!/(^|\\.)alicdn\\.com$/.test(p.hostname) && p.hostname !== 'itemcdn.tmall.com') return '';
      p.protocol = 'https:';
      p.search = '';
      p.hash = '';
      return isImage(p.href) ? p.href : '';
    } catch (e) { return ''; }
  }
  function pushImages(target, value) {
    var list = Array.isArray(value) ? value : (value ? [value] : []);
    for (var i = 0; i < list.length && target.length < 40; i++) {
      var u = imageUrl(list[i]);
      if (u && target.indexOf(u) === -1) target.push(u);
    }
  }
  function container(o) {
    if (!o || typeof o !== 'object') return null;
    nodes++;
    if (nodes > MAX_NODES) { truncated = true; return null; }
    return o;
  }
  function specText(entry) {
    var attrs = own(entry, 'specAttrs') || own(entry, 'specAttrsList');
    if (typeof attrs === 'string' && attrs) return attrs;
    if (Array.isArray(attrs)) {
      var parts = [];
      for (var i = 0; i < attrs.length; i++) {
        var a = attrs[i];
        if (typeof a === 'string') { if (a) parts.push(a); continue; }
        var name = text(own(a, 'name') || own(a, 'propName') || '', 40);
        var value = text(own(a, 'value') || own(a, 'propValue') || '', 80);
        if (value) parts.push(name ? name + ': ' + value : value);
      }
      if (parts.length) return parts.join('; ');
    }
    var props = own(entry, 'skuProps') || own(entry, 'skuPropList');
    if (Array.isArray(props)) {
      var out = [];
      for (var j = 0; j < props.length; j++) {
        var p = props[j];
        var v = text(own(p, 'value') || own(p, 'name') || '', 80);
        var n = text(own(p, 'propName') || own(p, 'name') || '', 40);
        if (v) out.push(n && n !== v ? n + ': ' + v : v);
      }
      if (out.length) return out.join('; ');
    }
    return text(own(entry, 'skuName') || own(entry, 'name') || own(entry, 'specId') || '', 200);
  }
  function makeSku(entry, fallbackId) {
    if (!container(entry)) return null;
    var skuId = text(own(entry, 'skuId') || own(entry, 'id') || fallbackId || '', 64);
    var specId = text(own(entry, 'specId') || '', 64);
    var spec = specText(entry);
    var price = num(own(entry, 'price') || own(entry, 'discountPrice') || own(entry, 'salePrice'));
    var stock = own(entry, 'canBookCount');
    if (stock === undefined) stock = own(entry, 'quantity');
    if (stock === undefined) stock = own(entry, 'stock');
    var image = imageUrl(own(entry, 'imageUrl') || own(entry, 'imgUrl') || own(entry, 'skuImage') || '');
    var sku = {
      name: text(spec || own(entry, 'skuName') || own(entry, 'name') || ('SKU-' + (fallbackId || '')), 128),
      specDesc: spec,
    };
    if (price > 0) sku.purchasePrice = price;
    if (stock !== undefined && stock !== null && String(stock) !== '') {
      var s = parseInt(String(stock).replace(/[^0-9]/g, ''), 10);
      if (Number.isFinite(s)) sku.stock = s;
    }
    if (specId) sku.specId = specId;
    if (skuId) sku._skuId = skuId;
    if (image) sku._skuImage = image;
    return sku;
  }
  function addSkus(target, seen, source) {
    if (!source || target.length > 500) return;
    var list = source;
    if (!Array.isArray(list) && typeof list === 'object') {
      list = [];
      var keys = Object.keys(source).slice(0, 500);
      for (var k = 0; k < keys.length; k++) list.push(source[keys[k]]);
    }
    if (!Array.isArray(list)) return;
    for (var i = 0; i < list.length && target.length < 500; i++) {
      var sku = makeSku(list[i], '');
      if (!sku) continue;
      var key = (sku._skuId || '') + '|' + (sku.specDesc || sku.name);
      if (seen[key]) continue;
      seen[key] = true;
      target.push(sku);
    }
  }

  function parseModel(model, out) {
    if (!container(model)) return out;
    var od = own(model, 'offerDetail') || own(model, 'offer');
    if (od) {
      out.productName = out.productName || text(own(od, 'subject') || own(od, 'title'), 200);
      pushImages(out.images, own(od, 'imageList') || own(od, 'images') || own(od, 'mainImageList'));
      var attrs = own(od, 'featureAttributes') || own(od, 'attributes');
      if (Array.isArray(attrs)) {
        var parts = [];
        for (var i = 0; i < attrs.length && i < 200; i++) {
          var a = attrs[i];
          var name = text(own(a, 'name') || own(a, 'attributeName'), 60);
          var v = own(a, 'value');
          var value = Array.isArray(v) ? v.join(', ') : text(v, 300);
          if (name && value) parts.push(name + ': ' + value);
        }
        if (parts.length) out.description = parts.join('\\n');
      }
      out.categoryId = out.categoryId || text(own(od, 'leafCategoryId') || own(od, 'categoryId'), 40);
      out.categoryName = out.categoryName || text(own(od, 'leafCategoryName') || own(od, 'categoryName'), 120);
      out.detailUrl = out.detailUrl || text(own(od, 'detailUrl'), 500);
    }
    var cpm = own(model, 'customizedProcessingModel');
    var ny = own(cpm, 'nySkuModel');
    var skuModel = own(cpm, 'skuModel');
    addSkus(out.skuList, out._seen, own(ny, 'skuInfoMap'));
    addSkus(out.skuList, out._seen, own(cpm, 'skuInfoMap'));
    addSkus(out.skuList, out._seen, own(skuModel, 'skuMapOriginal') || own(skuModel, 'skuMap') || own(skuModel, 'skuInfoMap'));
    var trade = own(model, 'tradeModel');
    addSkus(out.skuList, out._seen, own(trade, 'skuMap'));
    var dd = own(model, 'detailDescription');
    var fi = own(dd, 'freightInfo');
    if (fi) {
      var uw = num(own(fi, 'unitWeight'));
      if (uw > 0) out.weight_g = out.weight_g || (uw < 10 ? uw * 1000 : uw);
      out.location = text(own(fi, 'location'), 120);
    }
    var pws = own(dd, 'pieceWeightScale');
    var info = own(pws, 'pieceWeightScaleInfo');
    if (Array.isArray(info)) {
      for (var j = 0; j < info.length && j < 300; j++) {
        var row = info[j];
        var l = num(own(row, 'length')), w = num(own(row, 'width')), h = num(own(row, 'height'));
        if (l > 0 && w > 0 && h > 0) {
          out.packageSize = out.packageSize || (l + '*' + w + '*' + h + ' cm');
          out.packageDimensions = out.packageDimensions || { length_cm: l, width_cm: w, height_cm: h };
          break;
        }
      }
      for (var k = 0; k < info.length && k < 300; k++) {
        var gw = num(own(info[k], 'weight'));
        if (gw > 0) { out.weight_g = out.weight_g || gw; break; }
      }
    }
    return out;
  }

  function parseLegacy(init, out) {
    var rd = at(init, ['result', 'data']);
    if (!rd) rd = at(init, ['data']);
    if (rd) {
      var title = at(rd, ['productTitle', 'fields', 'title']) || own(rd, 'subject') || own(rd, 'title');
      out.productName = out.productName || text(title, 200);
      pushImages(out.images, own(rd, 'offerImgList') || own(rd, 'imageList') || own(rd, 'images') || own(rd, 'mainImageList'));
      var attrs = at(rd, ['productParams', 'fields', 'attributes']);
      if (Array.isArray(attrs)) {
        var parts = [];
        for (var i = 0; i < attrs.length && i < 200; i++) {
          var a = attrs[i];
          var name = text(own(a, 'name'), 60);
          var value = text(own(a, 'value'), 300);
          if (name && value) parts.push(name + ': ' + value);
        }
        if (parts.length) out.description = out.description || parts.join('\\n');
      }
      out.categoryId = out.categoryId || text(own(rd, 'categoryId') || own(rd, 'leafCategoryId'), 40);
      out.categoryName = out.categoryName || text(own(rd, 'categoryName') || own(rd, 'leafCategoryName'), 120);
      var sm = own(rd, 'skuModel');
      addSkus(out.skuList, out._seen, own(sm, 'skuInfoMap'));
      addSkus(out.skuList, out._seen, own(sm, 'skuMapOriginal') || own(sm, 'skuMap'));
      var tm = own(rd, 'tradeModel');
      addSkus(out.skuList, out._seen, own(tm, 'skuMap'));
      var pack = at(rd, ['productPackInfo', 'fields']);
      if (pack) {
        var uw = num(own(pack, 'unitWeight'));
        if (uw > 0) out.weight_g = out.weight_g || (uw < 10 ? uw * 1000 : uw);
        var dims = own(pack, 'packageDimensions') || own(pack, 'unitSize');
        if (dims) out.packageSize = out.packageSize || text(dims, 120);
      }
    }
    var model = at(init, ['result', 'global', 'globalData', 'model']);
    if (!model) model = at(init, ['global', 'globalData', 'model']);
    if (model) parseModel(model, out);
    return out;
  }

  function domFallback(out) {
    if (!out.productName) {
      var h1 = document.querySelector('h1, .title-text, .offer-title, [class*="title"]');
      out.productName = text((h1 && h1.textContent) || document.title, 200);
    }
    if (!out.images.length) {
      var imgs = document.querySelectorAll('img');
      for (var i = 0; i < imgs.length && out.images.length < 20; i++) {
        var u = imageUrl(imgs[i].currentSrc || imgs[i].getAttribute('src') || imgs[i].getAttribute('data-src'));
        if (u && out.images.indexOf(u) === -1) out.images.push(u);
      }
    }
    return out;
  }

  var href = String(location.href);
  var match = href.match(/\\/offer\\/([1-9]\\d{5,19})\\.html/);
  if (!match) return { error: 'not_detail_page', href: href.slice(0, 200) };
  var offerId = match[1];
  var out = {
    offerId: offerId,
    sourceUrl: location.origin + '/offer/' + offerId + '.html',
    productName: '', images: [], skuList: [], description: '',
    weight_g: 0, packageSize: '', packageDimensions: null,
    categoryId: '', categoryName: '', detailUrl: '', _seen: {},
  };

  var gd = own(window, 'globalData') || own(window, '__GLOBAL_DATA');
  if (gd) {
    var model = at(gd, ['result', 'global', 'globalData', 'model']);
    if (model) parseModel(model, out);
  }
  var init = own(window, '__INIT_DATA') || own(window, '__INIT_DATA__') || own(window, '__detail_data__');
  if (init) parseLegacy(init, out);
  var ctx = own(window, 'context');
  if (ctx) parseLegacy({ result: own(ctx, 'result') }, out);

  if (!out.productName) domFallback(out);
  if (!out.detailImages) out.detailImages = [];
  if (!out.description) out.description = '';
  delete out._seen;
  out.truncated = truncated;

  var result = {
    offerId: out.offerId,
    sourceUrl: out.sourceUrl,
    pageUrl: href.slice(0, 300),
    productName: out.productName,
    images: out.images.slice(0, 20),
    detailImages: out.detailImages.slice(0, 30),
    detailHtml: (own(window, '__detail_html__') || '').slice(0, 100000),
    skuList: out.skuList.slice(0, 500),
    description: out.description.slice(0, 20000),
    weight_g: out.weight_g > 0 ? Math.round(out.weight_g) : 0,
    packageSize: out.packageSize || '',
    packageDimensions: out.packageDimensions || null,
    sourceCategory: (out.categoryId || out.categoryName) ? {
      categoryId: out.categoryId || undefined,
      categoryName: out.categoryName || undefined,
    } : undefined,
    detailUrl: out.detailUrl || '',
    descSource: 'page',
    truncated: truncated,
  };
  return result;
}`;
