let nextId = 1;

function makeId() {
  const value = nextId++;
  return `${value}:${value + 100}`;
}

class MockNode {
  constructor(type, name) {
    this.id = makeId();
    this.type = type;
    this.name = name || type;
    this.parent = null;
    this.removed = false;
    this.x = 0;
    this.y = 0;
    this.width = 100;
    this.height = 100;
    this.visible = true;
    this.locked = false;
    this.opacity = 1;
    this.constraints = { horizontal: 'LEFT', vertical: 'TOP' };
    this.effects = [];
    this.reactions = [];
    this.boundVariables = {};
  }

  get absoluteBoundingBox() {
    let x = this.x;
    let y = this.y;
    let parent = this.parent;
    while (parent && parent.type !== 'PAGE') {
      x += parent.x || 0;
      y += parent.y || 0;
      parent = parent.parent;
    }
    return { x, y, width: this.width, height: this.height };
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
  }

  appendChild(child) {
    if (child.parent && child.parent.children) {
      const index = child.parent.children.indexOf(child);
      if (index >= 0) child.parent.children.splice(index, 1);
    }
    child.parent = this;
    if (!this.children) this.children = [];
    this.children.push(child);
  }

  insertChild(index, child) {
    if (child.parent && child.parent.children) {
      const oldIndex = child.parent.children.indexOf(child);
      if (oldIndex >= 0) child.parent.children.splice(oldIndex, 1);
    }
    child.parent = this;
    if (!this.children) this.children = [];
    this.children.splice(Math.max(0, Math.min(index, this.children.length)), 0, child);
  }

  clone() {
    const copy = new this.constructor(this.type, this.name);
    copy.x = this.x;
    copy.y = this.y;
    copy.width = this.width;
    copy.height = this.height;
    copy.visible = this.visible;
    copy.locked = this.locked;
    copy.opacity = this.opacity;
    copy.constraints = { ...this.constraints };
    copy.effects = JSON.parse(JSON.stringify(this.effects));
    if ('fills' in this) copy.fills = JSON.parse(JSON.stringify(this.fills));
    if ('strokes' in this) copy.strokes = JSON.parse(JSON.stringify(this.strokes));
    if ('cornerRadius' in this) copy.cornerRadius = this.cornerRadius;
    if ('layoutMode' in this) {
      copy.layoutMode = this.layoutMode;
      copy.itemSpacing = this.itemSpacing;
      copy.paddingTop = this.paddingTop;
      copy.paddingRight = this.paddingRight;
      copy.paddingBottom = this.paddingBottom;
      copy.paddingLeft = this.paddingLeft;
      copy.primaryAxisAlignItems = this.primaryAxisAlignItems;
      copy.counterAxisAlignItems = this.counterAxisAlignItems;
      copy.primaryAxisSizingMode = this.primaryAxisSizingMode;
      copy.counterAxisSizingMode = this.counterAxisSizingMode;
      copy.layoutSizingHorizontal = this.layoutSizingHorizontal;
      copy.layoutSizingVertical = this.layoutSizingVertical;
      copy.clipsContent = this.clipsContent;
    }
    if ('characters' in this) {
      copy.characters = this.characters;
      copy.fontName = { ...this.fontName };
      copy.fontSize = this.fontSize;
      copy.textAutoResize = this.textAutoResize;
      copy.textAlignHorizontal = this.textAlignHorizontal;
      copy.textAlignVertical = this.textAlignVertical;
      copy.lineHeight = this.lineHeight;
      copy.letterSpacing = this.letterSpacing;
    }
    if (this.children) {
      for (const child of this.children) {
        const childCopy = child.clone();
        copy.appendChild(childCopy);
      }
    }
    return copy;
  }

  remove() {
    this.removed = true;
    if (this.parent && this.parent.children) {
      const index = this.parent.children.indexOf(this);
      if (index >= 0) this.parent.children.splice(index, 1);
    }
  }

  async exportAsync({ format }) {
    if (format === 'SVG') return new TextEncoder().encode('<svg></svg>');
    return new Uint8Array([80, 78, 71, 1, 2, 3]);
  }

  setProperties(properties) {
    this.componentProperties = { ...(this.componentProperties || {}), ...properties };
  }

  swapComponent(component) {
    this.componentId = component.id;
  }
}

class MockPage extends MockNode {
  constructor(name) {
    super('PAGE', name);
    this.children = [];
    this.backgrounds = [];
    this.selection = [];
  }
  clone() {
    const copy = new MockPage(this.name);
    for (const child of this.children) copy.appendChild(child.clone());
    return copy;
  }
}

class MockFrame extends MockNode {
  constructor(type, name) {
    super(type, name);
    this.children = [];
    this.fills = [];
    this.strokes = [];
    this.cornerRadius = 0;
    this.strokeWeight = 1;
    this.strokeAlign = 'INSIDE';
    this.layoutMode = 'NONE';
    this.itemSpacing = 0;
    this.paddingTop = 0;
    this.paddingRight = 0;
    this.paddingBottom = 0;
    this.paddingLeft = 0;
    this.primaryAxisAlignItems = 'MIN';
    this.counterAxisAlignItems = 'MIN';
    this.primaryAxisSizingMode = 'AUTO';
    this.counterAxisSizingMode = 'AUTO';
    this.layoutSizingHorizontal = 'FIXED';
    this.layoutSizingVertical = 'FIXED';
    this.clipsContent = true;
    this.componentPropertyDefinitions = {};
  }
}

class MockGroup extends MockNode {
  constructor(name) {
    super('GROUP', name);
    this.children = [];
  }
}

class MockRect extends MockNode {
  constructor(type, name) {
    super(type, name);
    this.fills = [];
    this.strokes = [];
    this.cornerRadius = 0;
    this.strokeWeight = 1;
    this.strokeAlign = 'INSIDE';
  }
}

class MockText extends MockNode {
  constructor(name) {
    super('TEXT', name);
    this.characters = 'Text';
    this.fontName = { family: 'Inter', style: 'Regular' };
    this.fontSize = 16;
    this.textAutoResize = 'WIDTH_AND_HEIGHT';
    this.textAlignHorizontal = 'LEFT';
    this.textAlignVertical = 'TOP';
    this.textCase = 'ORIGINAL';
    this.textDecoration = 'NONE';
    this.paragraphSpacing = 0;
    this.lineHeight = { unit: 'AUTO' };
    this.letterSpacing = { unit: 'PERCENT', value: 0 };
    this.fills = [];
    this.strokes = [];
    this.strokeWeight = 1;
    this.strokeAlign = 'INSIDE';
    this.hyperlink = null;
  }

  getRangeAllFontNames() {
    return [this.fontName];
  }
}

export function createMockFigma() {
  const root = new MockPage('Document');
  const page = new MockPage('Page 1');
  page.parent = root;
  root.children = [page];
  const currentPage = page;
  const pluginData = new Map();
  const uiMessages = [];
  const handlers = {};

  const figma = {
    mixed: Symbol('mixed'),
    fileKey: 'mock-file',
    editorType: 'figma',
    root,
    currentPage,
    currentUser: { name: 'Tester' },
    viewport: {
      center: { x: 0, y: 0 },
      zoom: 1,
      scrollAndZoomIntoView(nodes) {
        this.center = { x: nodes[0]?.x || 0, y: nodes[0]?.y || 0 };
      },
    },
    ui: {
      onmessage: null,
      postMessage(message) {
        uiMessages.push(message);
      },
    },
    showUI() {},
    notify() {},
    on(event, handler) {
      handlers[event] = handler;
    },
    async loadFontAsync() {},
    async listAvailableFontsAsync() {
      return [{ fontName: { family: 'Inter', style: 'Regular' } }];
    },
    async loadAllPagesAsync() {},
    async getLocalPaintStylesAsync() { return []; },
    async getLocalTextStylesAsync() { return []; },
    async getLocalEffectStylesAsync() { return []; },
    async setCurrentPageAsync(nextPage) {
      figma.currentPage = nextPage;
    },
    createFrame() {
      const node = new MockFrame('FRAME', 'Frame');
      currentPage.appendChild(node);
      return node;
    },
    createRectangle() {
      const node = new MockRect('RECTANGLE', 'Rectangle');
      currentPage.appendChild(node);
      return node;
    },
    createEllipse() {
      const node = new MockRect('ELLIPSE', 'Ellipse');
      currentPage.appendChild(node);
      return node;
    },
    createText() {
      const node = new MockText('Text');
      currentPage.appendChild(node);
      return node;
    },
    createComponent() {
      const node = new MockFrame('COMPONENT', 'Component');
      currentPage.appendChild(node);
      return node;
    },
    createPage() {
      const next = new MockPage('Page');
      next.parent = root;
      root.children.push(next);
      return next;
    },
    group(nodes, parent) {
      const group = new MockGroup('Group');
      parent.appendChild(group);
      for (const node of nodes) group.appendChild(node);
      return group;
    },
    createImage() {
      return { hash: 'mock-image-hash' };
    },
    getNodeById(id) {
      return findNode(root, id);
    },
    async getNodeByIdAsync(id) {
      return findNode(root, id);
    },
    async rootFindAll() {
      return [];
    },
  };

  root.getPluginData = (key) => pluginData.get(key) || '';
  root.setPluginData = (key, value) => pluginData.set(key, value);
  root.findAll = (predicate) => {
    const out = [];
    const stack = [...root.children];
    while (stack.length) {
      const node = stack.pop();
      if (predicate(node)) out.push(node);
      if (node.children) stack.push(...node.children);
    }
    return out;
  };
  root.findAllWithCriteria = ({ types }) => root.findAll((node) => types.includes(node.type));

  function findNode(container, id) {
    if (container.id === id) return container;
    if (!container.children) return null;
    for (const child of container.children) {
      const found = findNode(child, id);
      if (found) return found;
    }
    return null;
  }

  return {
    figma,
    root,
    currentPage,
    page,
    uiMessages,
    handlers,
    nextMessage() {
      return uiMessages.shift();
    },
    findNode: (id) => findNode(root, id),
  };
}
