export const RECIPES = [
  {
    id: 'masala-chai-toast',
    name: 'Masala Chai & Butter Toast',
    summary: 'Spiced milk tea paired with warm buttered toast.',
    regions: ['IN', 'GB', 'all'],
    baseServings: 2,
    prepTimeMin: 10,
    tags: ['Breakfast', 'Quick'],
    keywords: ['chai', 'masala chai', 'tea', 'toast', 'breakfast'],
    ingredients: [
      { key: 'tea', productId: 28, name: 'Tea', quantity: 1, unit: 'pack' },
      { key: 'milk', productId: 1, name: 'Milk', quantity: 1, unit: '1L' },
      { key: 'bread', productId: 20, name: 'Bread', quantity: 1, unit: '400g' },
      { key: 'butter', productId: 8, name: 'Butter', quantity: 1, unit: '100g' }
    ]
  },
  {
    id: 'paneer-butter-masala',
    name: 'Paneer Butter Masala & Rice',
    summary: 'Creamy tomato paneer curry served over steamed basmati rice.',
    regions: ['IN', 'all'],
    baseServings: 4,
    prepTimeMin: 30,
    tags: ['Dinner', 'Vegetarian'],
    keywords: ['paneer', 'paneer butter masala', 'curry', 'dinner', 'indian'],
    ingredients: [
      { key: 'paneer', productId: 7, name: 'Paneer', quantity: 2, unit: '200g' },
      { key: 'tomatoes', productId: 16, name: 'Tomatoes', quantity: 1, unit: '1kg' },
      { key: 'butter', productId: 8, name: 'Butter', quantity: 1, unit: '100g' },
      { key: 'milk', productId: 1, name: 'Milk', quantity: 1, unit: '1L' },
      { key: 'rice', productId: 29, name: 'Rice', quantity: 1, unit: '5kg' }
    ]
  },
  {
    id: 'classic-omelette-toast',
    name: 'Classic Cheese Omelette & Toast',
    summary: 'Fluffy cheese-and-tomato omelette with whole-wheat toast.',
    regions: ['US', 'GB', 'FR', 'DE', 'all'],
    baseServings: 2,
    prepTimeMin: 12,
    tags: ['Breakfast', 'High Protein'],
    keywords: ['omelette', 'omelet', 'eggs', 'cheese omelette', 'breakfast'],
    ingredients: [
      { key: 'eggs', productId: 5, name: 'Eggs', quantity: 1, unit: '12 pcs' },
      { key: 'cheese', productId: 6, name: 'Cheese', quantity: 1, unit: '200g' },
      { key: 'tomatoes', productId: 16, name: 'Tomatoes', quantity: 1, unit: '1kg' },
      { key: 'butter', productId: 8, name: 'Butter', quantity: 1, unit: '100g' },
      { key: 'brown-bread', productId: 22, name: 'Brown Bread', quantity: 1, unit: '400g' }
    ]
  },
  {
    id: 'chicken-quinoa-bowl',
    name: 'Grilled Chicken & Quinoa Bowl',
    summary: 'Protein-packed chicken breast over quinoa and cherry tomatoes.',
    regions: ['US', 'GB', 'FR', 'DE', 'all'],
    baseServings: 2,
    prepTimeMin: 25,
    tags: ['Lunch', 'High Protein'],
    keywords: ['chicken', 'quinoa', 'chicken bowl', 'salad', 'lunch', 'protein'],
    ingredients: [
      { key: 'chicken', productId: 33, name: 'Chicken Breast', quantity: 1, unit: '500g' },
      { key: 'quinoa', productId: 31, name: 'Quinoa', quantity: 1, unit: '500g' },
      { key: 'cherry-tomatoes', productId: 17, name: 'Cherry Tomatoes', quantity: 1, unit: '250g' },
      { key: 'butter', productId: 8, name: 'Butter', quantity: 1, unit: '100g' }
    ]
  },
  {
    id: 'tofu-rice-bowl',
    name: 'Tofu & Brown Rice Stir-Fry',
    summary: 'Plant-based seared tofu with cherry tomatoes and brown rice.',
    regions: ['JP', 'US', 'all'],
    baseServings: 2,
    prepTimeMin: 20,
    tags: ['Dinner', 'Plant-Based'],
    keywords: ['tofu', 'stir fry', 'stir-fry', 'brown rice', 'vegan', 'plant based'],
    ingredients: [
      { key: 'tofu', productId: 35, name: 'Tofu', quantity: 2, unit: '200g' },
      { key: 'brown-rice', productId: 30, name: 'Brown Rice', quantity: 1, unit: '5kg' },
      { key: 'cherry-tomatoes', productId: 17, name: 'Cherry Tomatoes', quantity: 1, unit: '250g' }
    ]
  },
  {
    id: 'fruit-almond-smoothie',
    name: 'Fresh Fruit & Almond Smoothie',
    summary: 'Chilled banana, mango, and apple blend with almond milk.',
    regions: ['all'],
    baseServings: 2,
    prepTimeMin: 5,
    tags: ['Snack', 'Plant-Based'],
    keywords: ['smoothie', 'fruit smoothie', 'mango smoothie', 'banana', 'snack'],
    ingredients: [
      { key: 'bananas', productId: 14, name: 'Bananas', quantity: 1, unit: '1 dozen' },
      { key: 'mangoes', productId: 15, name: 'Mangoes', quantity: 1, unit: '1kg' },
      { key: 'apples', productId: 10, name: 'Apples', quantity: 1, unit: '1kg' },
      { key: 'almond-milk', productId: 2, name: 'Almond Milk', quantity: 1, unit: '1L' }
    ]
  }
];

export class RecipeEngine {
  constructor(productCatalog, shoppingList, { recipes = RECIPES } = {}) {
    this.productCatalog = productCatalog;
    this.shoppingList = shoppingList;
    this.recipes = Array.isArray(recipes) ? recipes : RECIPES;
  }

  getRecipes({ regionCode = 'US', query = '' } = {}) {
    const region = String(regionCode || 'US').toUpperCase();
    const q = String(query || '').toLowerCase().trim();

    const filtered = this.recipes.filter((recipe) => {
      if (!q) return true;
      if (recipe.name.toLowerCase().includes(q)) return true;
      if (recipe.summary.toLowerCase().includes(q)) return true;
      if (recipe.tags?.some((t) => t.toLowerCase().includes(q))) return true;
      if (recipe.keywords?.some((k) => k.toLowerCase().includes(q) || q.includes(k.toLowerCase()))) return true;
      return recipe.ingredients.some((ing) => ing.name.toLowerCase().includes(q));
    });

    return [...filtered].sort((a, b) => {
      const aMatch = a.regions.includes(region) ? 0 : 1;
      const bMatch = b.regions.includes(region) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return a.prepTimeMin - b.prepTimeMin;
    });
  }

  findRecipe(query) {
    const q = String(query || '').toLowerCase().trim();
    if (!q) return null;

    const exact = this.recipes.find((r) =>
      r.id === q ||
      r.name.toLowerCase() === q ||
      r.keywords?.some((k) => k.toLowerCase() === q)
    );
    if (exact) return exact;

    const partial = this.recipes.find((r) =>
      r.name.toLowerCase().includes(q) ||
      q.includes(r.name.toLowerCase()) ||
      r.keywords?.some((k) => q.includes(k.toLowerCase()) || k.toLowerCase().includes(q))
    );
    return partial || null;
  }

  _resolveProduct(ingredient) {
    if (!this.productCatalog) return null;
    if (ingredient.productId != null && typeof this.productCatalog.getById === 'function') {
      const byId = this.productCatalog.getById(ingredient.productId);
      if (byId) return byId;
    }
    if (typeof this.productCatalog.findBestMatch === 'function') {
      return this.productCatalog.findBestMatch(ingredient.name);
    }
    return null;
  }

  buildRecipeCartPlan(recipeOrId, { servings = null, regionCode = 'US', selectedIngredientKeys = null } = {}) {
    const recipe = typeof recipeOrId === 'string'
      ? this.recipes.find((r) => r.id === recipeOrId) || this.findRecipe(recipeOrId)
      : recipeOrId;
    if (!recipe) return null;

    const targetServings = Number.isFinite(Number(servings)) && Number(servings) >= 1
      ? Math.round(Number(servings))
      : recipe.baseServings;
    const scale = targetServings / Math.max(1, recipe.baseServings);
    const listItems = this.shoppingList?.getAll?.() || [];
    const selectionSet = selectedIngredientKeys ? new Set(selectedIngredientKeys) : null;

    let totalCostUsd = 0;
    let missingCostUsd = 0;
    let missingCount = 0;
    let inCartCount = 0;

    const items = recipe.ingredients.map((ing) => {
      const product = this._resolveProduct(ing);
      const scaledQty = Math.max(1, Math.ceil((ing.quantity || 1) * scale));
      const offer = product && typeof this.productCatalog?.getRegionalOffer === 'function'
        ? this.productCatalog.getRegionalOffer(product, regionCode)
        : null;
      const defaultUnit = (offer?.size) ||
        (product && this.productCatalog?.getDefaultSize?.(product)) ||
        product?.size ||
        ing.unit ||
        'pcs';
      const unitPriceUsd = offer?.priceUsd ?? (typeof product?.price === 'number' ? product.price : null);
      const lineTotalUsd = unitPriceUsd !== null ? Number((unitPriceUsd * scaledQty).toFixed(2)) : null;

      const targetName = String(product?.name || ing.name).toLowerCase().trim();
      const cartMatch = listItems.find((item) =>
        (product?.id != null && item.productId != null && String(item.productId) === String(product.id)) ||
        String(item.name || '').toLowerCase().trim() === targetName
      );
      const inCart = Boolean(cartMatch);
      const selected = selectionSet ? selectionSet.has(ing.key) : !inCart;

      if (inCart) inCartCount += 1;
      else missingCount += 1;

      if (lineTotalUsd !== null) {
        totalCostUsd += lineTotalUsd;
        if (!inCart) missingCostUsd += lineTotalUsd;
      }

      return {
        key: ing.key,
        name: product?.name || ing.name,
        productId: product?.id ?? ing.productId ?? null,
        product,
        category: product?.category || 'Other',
        quantity: scaledQty,
        unit: defaultUnit,
        unitPriceUsd,
        lineTotalUsd,
        inCart,
        cartQuantity: cartMatch?.quantity || 0,
        selected
      };
    });

    return {
      recipe,
      servings: targetServings,
      baseServings: recipe.baseServings,
      items,
      totalCount: items.length,
      inCartCount,
      missingCount,
      totalCostUsd: Number(totalCostUsd.toFixed(2)),
      missingCostUsd: Number(missingCostUsd.toFixed(2))
    };
  }

  addRecipeToCart(recipeOrId, {
    servings = null,
    onlyMissing = true,
    selectedIngredientKeys = null,
    regionCode = 'US'
  } = {}) {
    const plan = this.buildRecipeCartPlan(recipeOrId, { servings, regionCode, selectedIngredientKeys });
    if (!plan) {
      throw new Error('Recipe not found.');
    }

    const addedItems = [];
    const skippedInCart = [];
    const failedItems = [];

    for (const item of plan.items) {
      if (selectedIngredientKeys && !item.selected) {
        continue;
      }
      if (onlyMissing && item.inCart) {
        skippedInCart.push(item);
        continue;
      }
      const newItem = {
        id: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `recipe_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: item.name,
        category: item.category,
        quantity: item.quantity,
        unit: item.unit,
        productId: item.productId ?? undefined,
        completed: false
      };

      try {
        const res = this.shoppingList.add(newItem);
        if (res === false) {
          failedItems.push(item);
        } else {
          addedItems.push(newItem);
        }
      } catch {
        failedItems.push(item);
      }
    }

    return {
      recipe: plan.recipe,
      servings: plan.servings,
      addedItems,
      skippedInCart,
      failedItems
    };
  }
}
