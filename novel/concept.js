/* Planning prompts and validation for original fiction. */
(function (root) {
    'use strict';

    const system = '你是中文小说策划。围绕作者的素材提出具体、可写的创作方案。保留作者已经确定的内容。只返回合法 JSON。';
    const characterShape = '{"name":"姓名","role":"身份和剧情作用","drive":"想要什么、害怕失去什么","contradiction":"性格矛盾与会付出的代价","voice":"说话方式和一句示例台词","relations":"具体关系及冲突","arc":"可能的变化"}';

    function text(value) {
        return typeof value === 'string' ? value.trim() : '';
    }

    function prompt(task, source, instructions) {
        return [
            { role: 'system', content: system },
            { role: 'user', content: JSON.stringify({ task, source, instructions }) }
        ];
    }

    function character(item) {
        if (!text(item?.name) || !text(item?.drive) || !text(item?.role)) return null;
        const fields = { 身份与作用: 'role', 欲望与恐惧: 'drive', 矛盾与代价: 'contradiction', 说话方式: 'voice', 人物关系: 'relations', 人物弧光: 'arc' };
        return { category: 'character', name: text(item.name), content: Object.entries(fields)
            .filter(([, key]) => text(item[key])).map(([label, key]) => label + '：' + text(item[key])).join('\n') };
    }

    function pitches(input) {
        return prompt('提供三个可开书的不同方向', input,
            'preferences 中的每一项都是作者的硬性要求，三个方向都必须满足；未列出的部分自由发挥。用主角的关键选择、矛盾和代价拉开差异。'
            + '返回 {"pitches":[{"title":"暂定书名","pitch":"100字左右的故事钩子"}]}。没有提供灵感时自行构思。');
    }

    function randomIdea(input) {
        return prompt('给出一个新鲜的小说开头灵感', input,
            'preferences 是作者已选的偏好，必须契合。用一两句话写出一个具体的开场情境或反常事件，60字以内。返回 {"idea":"……"}');
    }

    function developCast(input, pitch) {
        const isLongSerial = text(input.preferences?.['篇幅']).split('、').includes('长篇连载');
        const scope = isLongSerial
            ? '给出8至10名人物和6至8条世界规则。开篇只安排3至5名与当前主线直接相关的人物登场，其余按剧情需要在后续引入。每个人的身份与作用注明何时登场、能推动什么剧情。'
                + '世界规则按题材覆盖日常和行业、社会制度、关键资源或能力的边界。每条都写明会约束谁、违背或利用规则会付出什么代价。控制每个字段的长度，优先保留具体信息。'
            : '给出3至5名主要人物和1至3条会影响行动的世界规则。';
        return prompt('为选定方向设计人物与世界规则', { ...input, pitch },
            'preferences 是硬性要求。' + scope + '人物应有不同目标和真实冲突，人物关系用准确姓名。'
            + '返回 {"title":"书名","genre":"题材","style":"视角和文风","characters":[' + characterShape + '],"world":[{"name":"规则名","content":"具体规则与代价"}]}');
    }

    function developOutline(input, pitch, cast) {
        return prompt('根据已确认的人物写出主线结构', { ...input, pitch, confirmedCast: cast },
            'confirmedCast 是作者已确认的人物和设定，不得改名、删减或改变其设定。preferences 是硬性要求。'
            + '在 turns 中先交代首卷目标、开局阶段的日常与经营或成长进展，再按时间列出后续关键转折，标清各自发生阶段；作者给出的卷目标与节奏优先。'
            + '返回 {"premise":"200字左右的主线概述","conflict":"核心冲突","growth":"主角弧光","turns":"首卷目标与后续关键转折","ending":"结局方向"}');
    }

    const eventShape = '{"title":"事件名","detail":"发生什么、推进到哪一步","chapters":2}';
    const PACES = {
        slow: { label: '慢热种田', rule: '节奏慢热，以日常和经营积累为主。日常事件（生活、相处、休息、小收获）约占一半，穿插在经营事件之间。每卷最多一到两次明显冲突，放在卷中或卷末。外部危机只通过新闻、闲聊等侧面出现。' },
        balanced: { label: '张弛有度', rule: '节奏张弛有度。日常事件约占三分之一，每个冲突之后安排缓冲和收获。每卷两到三次明显冲突，逐步升级，相邻冲突之间至少隔一个日常或经营事件。' },
        fast: { label: '紧凑爽快', rule: '节奏紧凑，事件推进快，冲突和爽点密集，日常可以短，但每个冲突仍要写出过程和后果。' }
    };
    const paceRule = pace => '【节奏：' + (PACES[pace] || PACES.slow).label + '】' + (PACES[pace] || PACES.slow).rule
        + '同一卷只解决本卷目标，后续卷的能力、技术和对手不要提前登场。';

    function developVolumes(input, pitch, cast, outline, pace) {
        return prompt('把全书分卷，并为第一卷拆出事件表', { ...input, pitch, confirmedCast: cast, confirmedOutline: outline },
            'confirmedCast 和 confirmedOutline 是作者已确认的内容，preferences 是硬性要求。' + paceRule(pace)
            + '先写全书分卷粗纲：每卷写清本卷目标、主要难题或对手、卷末主角到达的阶段，以及留给后续卷、本卷不会发生的内容。篇幅短时相应减少卷数。'
            + '只给第一卷拆事件表：按时间顺序列出具体的小进展，每个事件标注预计章数（1到4章）。日常生活、经营或成长的过程要拆成独立事件，例如准备、试探、碰壁、调整、完成。长篇连载的第一卷合计约30到60章。'
            + '返回 {"volumes":[{"title":"第一卷 卷名","goal":"本卷目标、难题与卷末状态"}],"events":[' + eventShape + ']}');
    }

    function nextVolume(source, pace) {
        return prompt('为下一卷拆出事件表', source,
            'volumeOutline 是作者定好的分卷粗纲，规划 target 这一卷，written 是它之前已写的各卷。承接已写剧情和人物现状，只安排这一卷的内容，更后面的卷留到以后。' + paceRule(pace)
            + '按时间顺序列出具体的小进展，每个事件标注预计章数（1到4章），日常和过程性内容也要单独成事件。'
            + '返回 {"title":"第N卷 卷名","goal":"本卷目标、难题与卷末状态","events":[' + eventShape + ']}');
    }

    function developChapters(input, pitch, cast, outline, volumePlan) {
        return prompt('写出开篇三章的细纲', { ...input, pitch, confirmedCast: cast, confirmedOutline: outline, volumePlan },
            '严格遵守作者灵感、偏好和已确认设定。volumePlan 里第一卷事件表标明了每个事件占第几章，前三章只写第1到3章对应的事件：一个事件占两章就分两章写，不得提前进入后面的事件。全书大纲和后续卷只用于理解方向。'
            + '除非作者明确要求快节奏，开篇应留出日常、互动和逐步积累的篇幅，每章围绕一个小进展。进展可以是建立日常节奏、关系变化、做出一个决定或完成一次试探。承担铺垫的章节可以自然收尾，悬念、高强度冲突和反转按需使用。'
            + '细纲按需要分场，每场一行，以「场一：」「场二：」开头，写清视角、人物行动及这一场的作用。伏笔只在合适处轻带，禁止用后期事件填补前三章。'
            + '返回 {"chapters":[{"title":"第一章 章名","outline":"场一：……\\n场二：……"}]}');
    }

    function reviseStep(messages, previous, feedback) {
        return [...messages, { role: 'assistant', content: previous },
            { role: 'user', content: JSON.stringify({ feedback, instructions: '按作者意见修改上一版，没提到的部分保留，已确认的内容不得改动，返回同样结构的完整 JSON。' }) }];
    }

    function develop(input, pitch) {
        return prompt('把选中的方向发展为可开写的小说', { ...input, pitch },
            '返回 {"title":"书名","genre":"题材","style":"视角和文风","premise":"主线、推动力和转折","characters":['
            + characterShape + '],"world":[{"name":"规则名","content":"具体规则与代价"}],"chapters":[{"title":"章名","outline":"视角人物、场景顺序、冲突与结尾"}]}。'
            + '给出3至5名有不同目标的人物，1至3条会影响行动的世界规则，以及前三章可直接动笔的细纲。人物关系使用方案中的准确姓名。');
    }

    function addCharacter(book, request) {
        return prompt('为当前作品设计一个新人物', {
            title: book.title, genre: book.genre, premise: book.premise, style: book.style, request,
            lore: (book.lore || []).filter(x => x.enabled !== false).map(({ category, name, content }) => ({ category, name, content }))
        }, '复用既有世界规则，设计能推动当前剧情、拥有独立目标的人物。已有角色只能成为关联对象。返回 ' + characterShape);
    }

    function readPitches(data) {
        return (Array.isArray(data?.pitches) ? data.pitches : []).map(x => ({
            title: text(x?.title), pitch: text(x?.pitch)
        })).filter(x => x.title && x.pitch).slice(0, 3);
    }

    function readCast(data) {
        const characters = (Array.isArray(data?.characters) ? data.characters : []).map(character).filter(Boolean);
        const world = (Array.isArray(data?.world) ? data.world : []).filter(x => text(x?.name) && text(x?.content))
            .map(x => ({ category: 'world', name: text(x.name), content: text(x.content) }));
        if (!characters.length) return null;
        const lore = [...characters, ...world].filter((x, i, all) => all.findIndex(y => y.category === x.category && y.name === x.name) === i);
        return { title: text(data.title), genre: text(data.genre), style: text(data.style), lore };
    }

    function readOutline(data) {
        const premise = text(data?.premise);
        if (!premise) return null;
        return { premise, arc: { conflict: text(data.conflict), growth: text(data.growth), turns: text(data.turns), ending: text(data.ending) } };
    }

    function readChapters(data) {
        return (Array.isArray(data?.chapters) ? data.chapters : []).map(x => ({
            title: text(x?.title), outline: text(x?.outline)
        })).filter(x => x.title && x.outline);
    }

    function readEvents(list) {
        return (Array.isArray(list) ? list : []).map(x => ({
            title: text(x?.title), detail: text(x?.detail),
            chapters: Math.min(9, Math.max(1, Math.round(Number(x?.chapters)) || 1))
        })).filter(x => x.title);
    }

    function readVolumes(data) {
        const volumes = (Array.isArray(data?.volumes) ? data.volumes : []).map(x => ({ title: text(x?.title), goal: text(x?.goal) }))
            .filter(x => x.title && x.goal);
        const events = readEvents(data?.events);
        return volumes.length && events.length ? { volumes, events } : null;
    }

    function readPlan(data) {
        const title = text(data?.title);
        const premise = text(data?.premise);
        const characters = (Array.isArray(data?.characters) ? data.characters : []).map(character).filter(Boolean);
        const world = (Array.isArray(data?.world) ? data.world : []).filter(x => text(x?.name) && text(x?.content))
            .map(x => ({ category: 'world', name: text(x.name), content: text(x.content) }));
        const chapters = (Array.isArray(data?.chapters) ? data.chapters : []).map(x => ({
            title: text(x?.title), outline: text(x?.outline)
        })).filter(x => x.title && x.outline).slice(0, 3);
        if (!title || !premise || !characters.length || !chapters.length) return null;
        const lore = [...characters, ...world].filter((x, i, all) => all.findIndex(y => y.category === x.category && y.name === x.name) === i);
        return { title, genre: text(data.genre), style: text(data.style), premise, lore, chapters };
    }

    root.NovelConcept = {
        pitches, develop, addCharacter, readPitches, readPlan, character,
        randomIdea, developCast, developOutline, developChapters, reviseStep, readCast, readOutline, readChapters,
        developVolumes, nextVolume, readEvents, readVolumes, PACES, paceRule
    };
})(window);
