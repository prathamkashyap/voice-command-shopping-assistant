export class ProductCatalog {
  constructor() {
    this.products = [];
  }

  async load() {
    const response = await fetch('/data/products.json');
    if (!response.ok) throw new Error('Failed to load products');
    this.products = await response.json();
  }

  findBestMatch(query) {
    const lowerQuery = String(query || '').trim().toLowerCase();
    if (!lowerQuery) return null;
    
    let bestMatch = null;
    let bestScore = 0;

    for (const product of this.products) {
      let score = 0;
      
      if (product.name.toLowerCase() === lowerQuery) {
        return product;
      }
      
      if (product.name.toLowerCase().includes(lowerQuery)) {
        score += 10;
      }
      
      for (const keyword of product.keywords) {
        if (lowerQuery.includes(keyword.toLowerCase())) {
          score += 5;
        }
        if (keyword.toLowerCase().includes(lowerQuery)) {
          score += 3;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestMatch = product;
      }
    }

    return bestMatch;
  }

  search(filters = {}) {
    let results = [...this.products];

    if (filters.query) {
      const query = filters.query.toLowerCase();
      results = results.filter(p => 
        p.name.toLowerCase().includes(query) ||
        p.keywords.some(k => k.toLowerCase().includes(query))
      );
    }

    if (filters.brand) {
      const brand = filters.brand.toLowerCase();
      results = results.filter(p => p.brand.toLowerCase().includes(brand));
    }

    if (filters.category) {
      const category = filters.category.toLowerCase();
      results = results.filter(p => p.category.toLowerCase() === category);
    }

    if (filters.maxPrice !== null && filters.maxPrice !== undefined) {
      results = results.filter(p => p.price <= filters.maxPrice);
    }

    if (filters.isOrganic) {
      results = results.filter(p => p.keywords.some(k => k.toLowerCase().includes('organic')));
    }

    return results.sort((a, b) => a.price - b.price);
  }

  getSubstitutes(productName) {
    const query = String(productName || '').trim().toLowerCase();
    if (!query) return [];
    const product = this.products.find(p => p.name.toLowerCase() === query);
    const dietaryFallbackMap = {
      milk: ['Almond Milk', 'Soy Milk', 'Oat Milk'],
      bread: ['Multigrain Bread', 'Brown Bread'],
      sugar: ['Jaggery', 'Organic Sugar'],
      rice: ['Brown Rice'],
      'wheat flour': ['Multigrain Atta'],
      apples: ['Organic Apples'],
      oil: ['Olive Oil', 'Mustard Oil'],
      'cooking oil': ['Olive Oil', 'Mustard Oil'],
    };
    const substituteNames = new Set([
      ...(product?.substitutes || []),
      ...(dietaryFallbackMap[query] || []),
    ]);
    return this.products.filter(p => substituteNames.has(p.name) && p.name.toLowerCase() !== query);
  }

  getSeasonal(month = new Date().getMonth() + 1) {
    // Region-aware (Indian produce seasons) mapped to shipped catalog items.
    const seasonalMap = {
      1: ['Oranges', 'Apples'],
      2: ['Oranges', 'Apples'],
      3: ['Mangoes', 'Watermelon', 'Apples'],
      4: ['Mangoes', 'Watermelon', 'Tomatoes'],
      5: ['Mangoes', 'Watermelon', 'Tomatoes'],
      6: ['Mangoes', 'Watermelon', 'Bananas'],
      7: ['Bananas', 'Tomatoes', 'Watermelon'],
      8: ['Bananas', 'Tomatoes', 'Apples'],
      9: ['Apples', 'Pears', 'Oranges'],
      10: ['Apples', 'Oranges', 'Pears'],
      11: ['Oranges', 'Apples', 'Pears'],
      12: ['Oranges', 'Apples']
    };

    const seasonalNames = seasonalMap[month] || [];
    return this.products.filter(p => seasonalNames.includes(p.name));
  }

  getAll() {
    return [...this.products];
  }

  getById(id) {
    return this.products.find(p => p.id === id);
  }

  inferCategory(itemName) {
    const name = String(itemName || '').toLowerCase();
    if (/\b(milk|doodh|curd|yogurt|dahi|paneer|chhena|butter|makkhan|cheese|cheez|ghee|cream)\b/.test(name)) return 'Dairy';
    if (/\b(apple|apples|seb|banana|bananas|kela|kele|tomato|tomatoes|tamatar|onion|onions|pyaz|potato|potatoes|aloo|spinach|orange|oranges|santra|santre|mango|mangoes|aam|watermelon|tarbooj|pear|pears|naspati|nashpati|lemon|carrot|garlic|ginger)\b/.test(name)) return 'Produce';
    if (/\b(bread|bun|buns|pav|roti|croissant|cake|muffin|bagel|toast)\b/.test(name)) return 'Bakery';
    if (/\b(tea|chai|coffee|koffee|juice|soda|water|paani|pani|cola|drink|shake|lassi)\b/.test(name)) return 'Beverages';
    if (/\b(chicken|murga|fish|machli|machhli|mutton|prawn|egg|eggs|anda|ande|meat|salmon|beef|pork)\b/.test(name)) return 'Meat';
    if (/\b(soap|shampoo|toothpaste|manjan|dantmanjan|brush|lotion|wash|sanitizer|detergent|tissue)\b/.test(name)) return 'Personal Care';
    if (/\b(rice|chawal|flour|wheat|atta|sugar|cheeni|salt|namak|oil|tel|dal|lentil|spice|turmeric|haldi|cumin|jeera|chili|mirch|pasta|oats|cereal|biscuit|snacks|chips)\b/.test(name)) return 'Pantry';
    return 'Other';
  }

  parseMeasure(text) {
    const match = String(text || '').trim().match(/^(\d+(?:\.\d+)?)\s*([a-z]+)$/i) ||
      String(text || '').trim().match(/^(\d+(?:\.\d+)?)\s+([a-z]+)$/i);
    if (!match) return null;
    const value = parseFloat(match[1]);
    const rawUnit = match[2].toLowerCase();
    const map = {
      g: { dim: 'mass', factor: 1 },
      gram: { dim: 'mass', factor: 1 },
      grams: { dim: 'mass', factor: 1 },
      kg: { dim: 'mass', factor: 1000 },
      kgs: { dim: 'mass', factor: 1000 },
      kilogram: { dim: 'mass', factor: 1000 },
      kilograms: { dim: 'mass', factor: 1000 },
      ml: { dim: 'vol', factor: 1 },
      milliliter: { dim: 'vol', factor: 1 },
      milliliters: { dim: 'vol', factor: 1 },
      l: { dim: 'vol', factor: 1000 },
      liter: { dim: 'vol', factor: 1000 },
      liters: { dim: 'vol', factor: 1000 },
      litre: { dim: 'vol', factor: 1000 },
      litres: { dim: 'vol', factor: 1000 },
      pcs: { dim: 'count', factor: 1 },
      piece: { dim: 'count', factor: 1 },
      pieces: { dim: 'count', factor: 1 },
      dozen: { dim: 'count', factor: 12 },
    };
    const info = map[rawUnit];
    return info ? { value: value * info.factor, dim: info.dim } : null;
  }

  estimateItemPrice(item, product = null) {
    const matched = product ||
      (item?.productId ? this.getById(item.productId) : null) ||
      this.findBestMatch(item?.name);
    if (!matched || typeof matched.price !== 'number') return null;

    const qty = Number(item?.quantity) || 1;
    let itemMeasure = this.parseMeasure(`${qty} ${item?.unit || ''}`);
    if (!itemMeasure && item?.unit) {
      const unitMeasure = this.parseMeasure(item.unit);
      if (unitMeasure) {
        itemMeasure = { value: unitMeasure.value * qty, dim: unitMeasure.dim };
      }
    }
    const packMeasure = this.parseMeasure(matched.size);

    if (itemMeasure && packMeasure && itemMeasure.dim === packMeasure.dim && packMeasure.value > 0) {
      return Number(((itemMeasure.value / packMeasure.value) * matched.price).toFixed(2));
    }
    return Number((matched.price * qty).toFixed(2));
  }

  getDeal(product) {
    if (!product) return null;
    const deals = {
      Water: { discountPct: 20, badge: '20% OFF' },
      Milk: { discountPct: 15, badge: '15% OFF' },
      Apples: { discountPct: 20, badge: '20% OFF' },
      Bread: { discountPct: 10, badge: '10% OFF' },
      Eggs: { discountPct: 15, badge: '15% OFF' },
      Tea: { discountPct: 25, badge: '25% OFF' },
      'Almond Milk': { discountPct: 15, badge: '15% OFF' },
      'Organic Apples': { discountPct: 20, badge: '20% OFF' },
      Bananas: { discountPct: 10, badge: '10% OFF' },
      Tomatoes: { discountPct: 15, badge: '15% OFF' },
    };
    const deal = deals[product.name];
    if (!deal) return null;
    const originalPrice = Number((product.price / (1 - deal.discountPct / 100)).toFixed(2));
    return { ...deal, originalPrice };
  }
}