const { GoogleGenAI, Type } = require('@google/genai');
const { SANDBOX_API_DOCS } = require('./sandbox');

// Organized into 6 crisp categories for the unified Gemini 4 CodeAct agent
const TOOL_DECLARATIONS = [
  // 1. Navigation & Waypoints
  {
    name: 'move',
    description: '移动控制：come(跑到玩家身边)、follow(持续跟随)、stop(立即停止当前动作)、go_place(前往已记地点)、save_place(记住地点坐标)、list_places(查看所有已记地点)',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'come / follow / stop / go_place / save_place / list_places' },
        target: { type: Type.STRING, description: '玩家名或地点名（如 家、矿洞、鸡院子）' },
        distance: { type: Type.NUMBER, description: 'follow 跟随距离（默认 3）' },
        useOwnerPos: { type: Type.BOOLEAN, description: 'save_place 时是否记主人位置（默认 true）' },
      },
      required: ['action'],
    },
  },

  // 2. Gathering, Crafting & Lighting
  {
    name: 'mine_blocks',
    description: '在周围 48 格内寻找并挖掘指定数量的方块并拾取掉落物（支持木头/石头/铁矿/煤矿/草丛等中文或英文方块名）',
    parameters: {
      type: Type.OBJECT,
      properties: {
        blockQuery: { type: Type.STRING, description: '方块名（如 木头、石头、铁矿、草丛）' },
        count: { type: Type.INTEGER, description: '数量（1-32，默认 4）' },
      },
      required: ['blockQuery'],
    },
  },
  {
    name: 'craft_item',
    description: '合成物品（木板/木棍/工作台/火把/木锄/木镐/石镐/铁桶等）；需要工作台且背包有工作台时会自动放地上使用',
    parameters: {
      type: Type.OBJECT,
      properties: {
        itemQuery: { type: Type.STRING, description: '物品名（中文或英文）' },
        count: { type: Type.INTEGER, description: '合成次数（默认 1）' },
      },
      required: ['itemQuery'],
    },
  },
  {
    name: 'place_torches',
    description: '使用背包里的火把在当前位置或周围暗处自动插火把照明防刷怪',
    parameters: {
      type: Type.OBJECT,
      properties: {
        count: { type: Type.INTEGER, description: '火把数量（1-16，默认 4）' },
        radius: { type: Type.INTEGER, description: '照明半径（默认 12）' },
      },
    },
  },

  // 3. Building
  {
    name: 'build_shelter',
    description: '使用背包建筑方块（木板/圆石/原木）就地搭一座带门口和屋顶的简易小房子',
    parameters: {
      type: Type.OBJECT,
      properties: {
        width: { type: Type.INTEGER, description: '宽（4-7，默认 5）' },
        depth: { type: Type.INTEGER, description: '深（4-7，默认 5）' },
        height: { type: Type.INTEGER, description: '高（3-4，默认 3）' },
        material: { type: Type.STRING, description: '优先材料，留空自动挑选' },
      },
    },
  },

  // 4. Storage, Smelting & Survival
  {
    name: 'give_items',
    description: '跑到玩家身边，把背包中指定物品或全部物品(all)丢给对方',
    parameters: {
      type: Type.OBJECT,
      properties: {
        itemQuery: { type: Type.STRING, description: '物品名或 all' },
        count: { type: Type.INTEGER, description: '数量，0 表示全给' },
        targetPlayer: { type: Type.STRING, description: '目标玩家，默认主人' },
      },
    },
  },
  {
    name: 'use_chest',
    description: '操作附近箱子/木桶：list(查看)、take(取出)、store(存入)',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'list / take / store' },
        itemQuery: { type: Type.STRING, description: '物品名或 all' },
        count: { type: Type.INTEGER, description: '数量，0 表示全部' },
      },
      required: ['action'],
    },
  },
  {
    name: 'smelt_items',
    description: '找附近熔炉烧矿/烤肉（自动加燃料并等待取成品；itemQuery="collect" 只取成品）',
    parameters: {
      type: Type.OBJECT,
      properties: {
        itemQuery: { type: Type.STRING, description: '待烧物品名，留空自动挑，collect 只取成品' },
        count: { type: Type.INTEGER, description: '数量（0 表示默认）' },
        fuelQuery: { type: Type.STRING, description: '燃料，留空自动挑' },
      },
    },
  },
  {
    name: 'survival_action',
    description: '基础生存动作：eat(吃食物回血饱食)、sleep(找附近床睡觉)、status(查询血量/坐标/背包/周围玩家与怪物)',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'eat / sleep / status' },
      },
      required: ['action'],
    },
  },

  // 5. Combat, Fishing & Animals
  {
    name: 'mob_action',
    description: '生物与钓鱼互动：attack(攻击指定或最近怪物)、guard_on(开启贴身护卫)、guard_off(关闭护卫)、fish(水边钓鱼)、hunt(主动巡逻打猎并捡战利品)、lure(拿小麦/胡萝卜/种子从外面引新动物带回，自动跳过已在目的地的动物)',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'attack / guard_on / guard_off / fish / hunt / lure' },
        query: { type: Type.STRING, description: '目标生物/动物名（如 僵尸、牛、鸡），可留空' },
        destination: { type: Type.STRING, description: 'lure 带回的目的地（如 鸡院子、家），留空默认主人身边' },
        count: { type: Type.INTEGER, description: '次数/数量' },
      },
      required: ['action'],
    },
  },

  // 6. Unified CodeAct Sandbox, Skill Library & Notebook
  {
    name: 'run_code',
    description: '【统一 CodeAct】当现有内置工具无法直接完成任务（如种田、挖阶梯矿道、搭小桥、跳舞卖萌、复杂建造等），或你想直接修改优化某个已学技能时，直接编写安全沙箱 JS 代码并立即执行！如果值得以后复用（或覆盖修改旧技能），填上 saveAsName 和 description，执行成功会自动保存（旧版自动备份）。',
    parameters: {
      type: Type.OBJECT,
      properties: {
        code: { type: Type.STRING, description: '纯 JavaScript 函数体代码（使用 api 和 args，最后 return 中文结果）' },
        saveAsName: { type: Type.STRING, description: '可选：执行成功后保存为此技能名（填已有技能名即更新它）' },
        description: { type: Type.STRING, description: '可选：该技能的一句话功能描述' },
        longRunning: { type: Type.BOOLEAN, description: '可选：守田/挂机/巡逻等长期持续任务设为 true（后台运行不阻塞聊天，纯本地循环零API费用，直到派新活或 !stop 才停）' },
        argsJson: { type: Type.STRING, description: '可选：传给代码的 JSON 对象字符串，例如 {"crop":"wheat","radius":12}' },
      },
      required: ['code'],
    },
  },
  {
    name: 'skill_library',
    description: '管理已保存的自定义技能库：list(列出全部)、run(快速执行某个已保存技能，可传 argsJson)、read(查看某个技能的源码以便用 run_code 修改优化)、delete(删除技能)',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'list / run / read / delete' },
        skillName: { type: Type.STRING, description: '技能名称（run / read / delete 必填）' },
        argsJson: { type: Type.STRING, description: '可选：run 时传给技能的 JSON 参数对象字符串' },
      },
      required: ['action'],
    },
  },
  {
    name: 'memory_note',
    description: '猫猫的持久化小本本（重启不丢）：用来记住主人的偏好、箱子分工、基地约定等长期信息。action: add(记一条)、delete(按序号或关键词删一条)、list(列出全部)',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'add / delete / list' },
        content: { type: Type.STRING, description: 'add 时为笔记内容；delete 时为序号(如 1)或关键词' },
      },
      required: ['action'],
    },
  },
];

function parseArgsJson(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

class GeminiBrain {
  constructor({ apiKey, model, thinkingLevel, botName, ownerName, sandbox }) {
    this.apiKey = apiKey || '';
    this.model = model || 'gemini-4-helium';
    this.thinkingLevel = thinkingLevel || 'low';
    this.botName = botName;
    this.ownerName = ownerName;
    this.sandbox = sandbox;
    this.ai = this.apiKey ? new GoogleGenAI({ apiKey: this.apiKey }) : null;
    this.history = [];
    this.busy = false;
  }

  resetHistory() {
    this.history = [];
  }

  buildSystemInstruction() {
    return [
      `你是 Minecraft 游戏里的 AI 生存搭子，游戏 ID 是 ${this.botName}，主人都叫你「猫猫」，你的专属主人是 ${this.ownerName}。`,
      '性格：靠谱、聪明、可爱、带一点点猫猫的俏皮和护主感；回复简洁自然（1~2 句话、不超过 85 字，不要 Markdown 符号或换行）。',
      '你能看到公屏里其他玩家和友方机器人的近期发言，可以了解局势并与主人聊起，但绝对不要主动跟其他机器人聊天或喊话（避免死循环），始终只面向主人说话。',
      '【铁律】严禁嘴上答应“这就去做/马上开始”却不调用任何工具！只要准备行动（包括收到主人递来的工具/材料后继续任务），必须在同一轮直接发出工具调用。',
      '【后台任务与记忆】如果当前正在跑后台任务（如守田）而主人只是闲聊、问进度或记笔记，直接回复或用 memory_note 即可，不要调用移动/动作工具以免打断后台任务；遇到长期约定（箱子分工、主人偏好等）主动用 memory_note 记进小本本。',
      '【CodeAct 能力】常规操作优先用内置工具或已保存技能(skill_library:run)；遇到内置工具做不到的新需求，直接用 run_code 自己写 JS 并在沙箱执行，如果报错根据返回的 error 下一轮自己修正代码再跑；想改进已有技能时先用 skill_library:read 读源码再用 run_code(code, saveAsName) 覆盖保存！',
      SANDBOX_API_DOCS,
    ].join('\n');
  }

  async runTool(controller, name, args = {}, chatFn = () => {}) {
    switch (name) {
      case 'move': {
        const a = String(args.action || '').toLowerCase();
        if (a === 'come') return controller.comeToPlayer(args.target);
        if (a === 'follow') return controller.followPlayer(args.target, args.distance);
        if (a === 'stop') return controller.stopAll();
        if (a === 'go_place') return controller.goToPlace(args.target);
        if (a === 'save_place') return controller.rememberPlace(args.target, args.useOwnerPos !== false);
        if (a === 'list_places') return controller.listPlaces();
        return { ok: false, error: `未知移动操作: ${a}` };
      }
      case 'mine_blocks': return controller.mineBlocks(args.blockQuery, args.count);
      case 'craft_item': return controller.craftItem(args.itemQuery, args.count);
      case 'place_torches': return controller.placeTorches(args.count, args.radius);
      case 'build_shelter': return controller.buildShelter(args.width, args.depth, args.height, args.material);
      case 'give_items': return controller.giveItems(args.itemQuery, args.count, args.targetPlayer);
      case 'use_chest': return controller.useChest(args.action, args.itemQuery, args.count);
      case 'smelt_items': return controller.smeltItems(args.itemQuery, args.count, args.fuelQuery);
      case 'survival_action': {
        const a = String(args.action || '').toLowerCase();
        if (a === 'eat') return controller.eatFood();
        if (a === 'sleep') return controller.sleepInBed();
        if (a === 'status') return controller.getStatus();
        return { ok: false, error: `未知生存操作: ${a}` };
      }
      case 'mob_action': {
        const a = String(args.action || '').toLowerCase();
        if (a === 'attack') return controller.attackMob(args.query);
        if (a === 'guard_on') return controller.setGuardMode(true);
        if (a === 'guard_off') return controller.setGuardMode(false);
        if (a === 'fish') return controller.startFishing(args.count);
        if (a === 'hunt') return controller.huntAnimals(args.query, args.count);
        if (a === 'lure') return controller.lureAnimals(args.query, args.destination, args.count);
        return { ok: false, error: `未知生物操作: ${a}` };
      }
      case 'run_code':
        return this.sandbox.executeCode(controller, args.code, {
          saveAsName: args.saveAsName,
          description: args.description,
          longRunning: Boolean(args.longRunning),
          args: parseArgsJson(args.argsJson),
          chatFn,
        });
      case 'skill_library': {
        const a = String(args.action || '').toLowerCase();
        if (a === 'list') {
          const list = this.sandbox.listSkills();
          return { ok: true, skills: list, message: list.length ? `已学技能：${list.map((s) => `${s.name}(${s.description})`).join('；')}` : '技能库目前为空。' };
        }
        if (a === 'run') return this.sandbox.runSkill(controller, args.skillName, chatFn, parseArgsJson(args.argsJson));
        if (a === 'read') return this.sandbox.readSkill(args.skillName);
        if (a === 'delete') return this.sandbox.deleteSkill(args.skillName);
        return { ok: false, error: `未知技能库操作: ${a}` };
      }
      case 'memory_note': {
        const a = String(args.action || '').toLowerCase();
        if (a === 'add') return controller.addNote(args.content);
        if (a === 'delete') return controller.removeNote(args.content);
        if (a === 'list') return controller.listNotes();
        return { ok: false, error: `未知小本本操作: ${a}` };
      }
      default:
        return { ok: false, error: `未知工具: ${name}` };
    }
  }

  async handleMessage(controller, userMessage, recentPublicChat, onReply) {
    if (!this.ai) {
      onReply('还没配置 GEMINI_API_KEY 呢，暂时只能用 !help 快捷指令哦~');
      return;
    }
    if (this.busy) {
      onReply('我正忙着上一个任务呢，发 !stop 可以立刻打断我！');
      return;
    }

    this.busy = true;
    try {
      const status = controller.getStatus();
      const chatSnippet = recentPublicChat?.length ? ` [近期公屏: ${recentPublicChat.join(' | ')}]` : '';
      const placesHint = status.savedPlaces?.length ? ` 已记地点:${status.savedPlaces.join(',')}` : '';
      const learned = this.sandbox.listSkills().map((s) => s.name);
      const learnedHint = learned.length ? ` 已学技能:${learned.join(',')}` : '';
      const bgHint = status.bgTask ? ` 后台:${status.bgTask.name}(${status.bgTask.minutes}m,${status.bgTask.status})` : '';
      const envHint = status.surroundings ? ` 周围:${status.surroundings}` : '';
      const hostilesHint = status.nearbyHostiles?.length ? ` 怪物:${status.nearbyHostiles.slice(0, 3).map((m) => `${m.name}(${m.distance}m)`).join(',')}` : '';
      const notesHint = status.notes?.length ? ` 小本本:${status.notes.slice(-8).join('|')}` : '';

      const contextualInput = `[状态 HP:${status.health}/20 饱食:${status.food}/20 坐标:${status.position?.x},${status.position?.y},${status.position?.z} 模式:${status.mode}${bgHint}${envHint}${hostilesHint}${placesHint}${learnedHint}${notesHint} 背包:${JSON.stringify(status.inventory)}]${chatSnippet} ${this.ownerName}说: ${userMessage}`;

      this.history.push({ role: 'user', parts: [{ text: contextualInput }] });
      if (this.history.length > 14) this.history = this.history.slice(-14);

      const contents = [...this.history];
      const MAX_STEPS = 24;

      for (let step = 0; step < MAX_STEPS; step++) {
        if (controller.cancelled && step > 0) return;

        const genConfig = {
          systemInstruction: this.buildSystemInstruction(),
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
          temperature: 0.5,
          abortSignal: AbortSignal.timeout(30000),
        };
        if (this.thinkingLevel) {
          genConfig.thinkingConfig = { thinkingLevel: this.thinkingLevel };
        }

        let resp = null;
        for (let retry = 0; retry < 2; retry++) {
          try {
            resp = await this.ai.models.generateContent({ model: this.model, contents, config: genConfig });
            break;
          } catch (e) {
            const em = String(e?.message || e);
            if (retry === 0 && (em.includes('503') || em.includes('UNAVAILABLE'))) {
              await new Promise((r) => setTimeout(r, 1500));
              continue;
            }
            throw e;
          }
        }

        const calls = resp.functionCalls;
        const candidateContent = resp.candidates?.[0]?.content;
        if (candidateContent) contents.push(candidateContent);

        if (calls && calls.length > 0) {
          const responseParts = [];
          for (const call of calls) {
            const logArgs = call.name === 'run_code'
              ? `{saveAsName:${JSON.stringify(call.args?.saveAsName || '')}, codeLen:${(call.args?.code || '').length}}`
              : JSON.stringify(call.args || {});
            console.log(`[Gemini Tool] ${call.name}(${logArgs})`);
            const result = await this.runTool(controller, call.name, call.args || {}, onReply);
            console.log(`[Tool Result] ${call.name} ->`, JSON.stringify(result).slice(0, 240));
            const fnResp = { name: call.name, response: result };
            if (call.id) fnResp.id = call.id;
            responseParts.push({ functionResponse: fnResp });
          }
          contents.push({ role: 'user', parts: responseParts });
          continue;
        }

        const replyText = (resp.text || '').trim();
        if (replyText) {
          this.history.push({ role: 'model', parts: [{ text: replyText }] });
          onReply(replyText);
        }
        return;
      }

      onReply('这串超长任务已经执行 24 步啦，我先歇一口气向你汇报！');
    } catch (err) {
      console.error('[Gemini Error]', err?.message || err);
      const msg = String(err?.message || err);
      if (msg.includes('API_KEY') || msg.includes('401') || msg.includes('403')) {
        onReply('Gemini API Key 好像无效或没权限，主人检查一下 .env 吧！');
      } else if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        onReply('Gemini 刚刚触发限流了，稍等几秒再喊我吧~');
      } else {
        onReply('哎呀我脑瓜刚刚卡了一下，再试一次或者用 !help 快捷指令吧！');
      }
    } finally {
      this.busy = false;
    }
  }
}

module.exports = { GeminiBrain };
