"""Quick capture suggestions, daily reviews and record questions."""

from __future__ import annotations

import datetime as dt
import json
import os
import re
from typing import Any

from daybook import server as core

def parse_json_object(text: str) -> dict[str, Any]:
    try:
        value = json.loads(text)
        if isinstance(value, dict):
            return value
    except json.JSONDecodeError:
        pass
    start = text.find('{')
    end = text.rfind('}')
    if start != -1 and end != -1 and (start < end):
        value = json.loads(text[start:end + 1])
        if isinstance(value, dict):
            return value
    raise ValueError('AI response did not contain a JSON object.')

def compact_entry_context(entries: list[dict[str, Any]], limit: int=80) -> str:
    compact = []
    for item in entries[:limit]:
        compact.append({'id': item['id'], 'date': item['capture_date'], 'type': item['type'], 'title': item['title'], 'content': item['content'][:500], 'status': item['status'], 'priority': item['priority'], 'tags': item['tags'], 'project': item['project'], 'due_at': item['due_at'], 'remind_at': item['remind_at']})
    return json.dumps(compact, ensure_ascii=False)

def parse_local_datetime(text: str) -> str | None:
    base = core.local_now()
    day = base.date()
    if re.search('明天|tomorrow', text, re.IGNORECASE):
        day += dt.timedelta(days=1)
    elif re.search('后天', text):
        day += dt.timedelta(days=2)
    hour: int | None = None
    minute = 0
    match = re.search('(\\d{1,2})[:：点](\\d{1,2})?', text)
    if match:
        hour = int(match.group(1))
        if match.group(2):
            minute = int(match.group(2))
    elif re.search('早上|上午|morning', text, re.IGNORECASE):
        hour = 9
    elif re.search('中午|noon', text, re.IGNORECASE):
        hour = 12
    elif re.search('下午|pm', text, re.IGNORECASE):
        hour = 15
    elif re.search('晚上|今晚|evening|night', text, re.IGNORECASE):
        hour = 20
    if hour is None:
        return None
    if re.search('下午|晚上|今晚|pm|evening|night', text, re.IGNORECASE) and hour < 12:
        hour += 12
    hour = min(max(hour, 0), 23)
    minute = min(max(minute, 0), 59)
    return dt.datetime.combine(day, dt.time(hour, minute)).astimezone().replace(microsecond=0).isoformat()

def local_capture_suggestion(content: str) -> dict[str, Any]:
    lowered = content.lower()
    if re.search('问题|卡住|bug|error|why|为什么|不稳定|失败|报错', lowered):
        entry_type = 'problem'
    elif re.search('灵感|idea|可以|maybe|可能|假设|尝试', lowered):
        entry_type = 'idea'
    elif re.search('完成|读完|记录|总结|done|finished', lowered):
        entry_type = 'log'
    else:
        entry_type = 'todo'
    if re.search('p1|紧急|urgent|deadline|ddl|必须|高优先', lowered):
        priority = 'p1'
    elif re.search('p3|低优先|有空|later', lowered):
        priority = 'p3'
    else:
        priority = 'p2'
    tags = core.parse_json_list(re.findall('#([\\w\\-\\u4e00-\\u9fff]+)', content))
    domain_keywords = ['diffusion', 'ablation', 'agent', 'memory', 'rl', 'segmentation', 'recall', 'paper', 'review', 'baseline', 'scheduler', 'lesion']
    for keyword in domain_keywords:
        if keyword in lowered and keyword not in [tag.lower() for tag in tags]:
            tags.append(keyword)
    tags = tags[:5]
    project = ''
    project_match = re.search('(?:项目|project)[:：\\s]+([A-Za-z0-9_\\-\\u4e00-\\u9fff]+)', content, re.IGNORECASE)
    if project_match:
        project = project_match.group(1)
    elif 'lesiondiffusion' in lowered or 'lesion' in lowered:
        project = 'LesionDiffusion'
    elif 'agent' in lowered or 'memory' in lowered:
        project = 'Agent Memory'
    when = core.parse_local_datetime(content)
    first_line = content.strip().splitlines()[0]
    title = re.sub('#([\\w\\-\\u4e00-\\u9fff]+)', '', first_line).strip(' ：:-')
    return {'title': title[:80] or '未命名记录', 'type': entry_type, 'status': 'done' if entry_type == 'log' else 'open', 'priority': priority, 'tags': tags, 'project': project, 'capture_date': core.today_iso(), 'due_at': when if entry_type == 'todo' else None, 'remind_at': when, 'subtasks': [], 'note': '本地规则解析结果；配置 DEEPSEEK_API_KEY 后会启用语义解析。', 'mode': 'local'}

def local_daily_review(entries: list[dict[str, Any]]) -> dict[str, Any]:
    done = [item for item in entries if item['status'] in {'done', 'solved'}]
    open_todos = [item for item in entries if item['type'] == 'todo' and item['status'] not in {'done', 'solved', 'paused'}]
    open_problems = [item for item in entries if item['type'] == 'problem' and item['status'] != 'solved']
    ideas = [item for item in entries if item['type'] == 'idea']
    highlights = [item['title'] for item in done[:5]]
    blockers = [item['title'] for item in open_problems[:5]]
    tomorrow = [item['title'] for item in sorted(open_todos, key=core.sort_entry_priority)[:5]]
    risks = []
    if len(open_problems) >= 3:
        risks.append('未解决问题较多，建议先挑一个 P1 问题做最小验证。')
    if ideas and (not open_todos):
        risks.append('灵感已有积累，但还没有转化为明确待办。')
    return {'summary': f'本地复盘：共 {len(entries)} 条记录，完成 {len(done)} 条，开放待办 {len(open_todos)} 条，开放问题 {len(open_problems)} 个。', 'highlights': highlights, 'blockers': blockers, 'tomorrow': tomorrow, 'risks': risks, 'mode': 'local'}

def sort_entry_priority(item: dict[str, Any]) -> tuple[int, str]:
    priority = {'p1': 1, 'p2': 2, 'p3': 3, 'none': 4}
    return (priority.get(item.get('priority'), 4), str(item.get('due_at') or item.get('created_at') or ''))

def local_record_answer(question: str, entries: list[dict[str, Any]]) -> dict[str, Any]:
    tokens = [token.lower() for token in re.findall('[\\w\\u4e00-\\u9fff]+', question) if len(token) >= 2]
    scored = []
    for item in entries:
        text = ' '.join([item['title'], item['content'], item['project'], ' '.join(item['tags'])]).lower()
        score = sum((1 for token in tokens if token in text))
        if score:
            scored.append((score, item))
    matches = [item for _, item in sorted(scored, key=lambda pair: (-pair[0], pair[1]['capture_date']))[:8]]
    if not matches:
        matches = entries[:5]
    if not matches:
        answer = '本地记录里还没有足够信息回答这个问题。'
    else:
        lines = ['本地检索到这些相关记录：']
        for item in matches:
            lines.append(f"- {item['capture_date']} [{core.labels_for_backend(item['type'])}] {item['title']}")
        answer = '\n'.join(lines)
    return {'answer': answer, 'recordIds': [item['id'] for item in matches], 'mode': 'local'}

def labels_for_backend(entry_type: str) -> str:
    return {'todo': '待办', 'idea': '灵感', 'problem': '问题', 'log': '记录'}.get(entry_type, entry_type)

def ai_suggest_capture(payload: dict[str, Any]) -> dict[str, Any]:
    content = str(payload.get('content') or '').strip()
    if not content:
        raise ValueError('content is required')
    if not os.environ.get('DEEPSEEK_API_KEY', '').strip():
        return core.local_capture_suggestion(content)
    current_date = core.today_iso()
    current_time = core.now_iso()
    user_context = str(payload.get('context') or '').strip()
    messages = [{'role': 'system', 'content': '你是一个本地科研日程本的结构化助手。请把研究生随手写下的中文或英文记录整理为可执行的日程本条目。只输出 JSON，不要输出 Markdown。字段必须包括：title, type, status, priority, tags, project, capture_date, due_at, remind_at, subtasks, note。type 只能是 todo/idea/problem/log；status 只能是 open/doing/done/solved/paused；priority 只能是 p1/p2/p3/none。due_at/remind_at 如无法判断就返回 null；能判断时返回本地 ISO 8601 字符串。tags 返回短标签数组，最多 5 个。subtasks 返回字符串数组，最多 6 个。'}, {'role': 'user', 'content': json.dumps({'now': current_time, 'today': current_date, 'user_context': user_context, 'raw_capture': content}, ensure_ascii=False)}]
    result = core.parse_json_object(core.call_deepseek(messages, temperature=0.1, json_mode=True))
    suggestion = {'title': str(result.get('title') or content[:80]), 'type': str(result.get('type') or 'todo').lower(), 'status': str(result.get('status') or 'open').lower(), 'priority': str(result.get('priority') or 'p2').lower(), 'tags': core.parse_json_list(result.get('tags')), 'project': str(result.get('project') or ''), 'capture_date': str(result.get('capture_date') or current_date), 'due_at': result.get('due_at') or None, 'remind_at': result.get('remind_at') or None, 'subtasks': [str(item).strip() for item in result.get('subtasks', []) if str(item).strip()][:6], 'note': str(result.get('note') or '')}
    if suggestion['type'] not in core.ENTRY_TYPES:
        suggestion['type'] = 'todo'
    if suggestion['status'] not in core.STATUSES:
        suggestion['status'] = 'open'
    if suggestion['priority'] not in core.PRIORITIES:
        suggestion['priority'] = 'p2'
    return suggestion

def ai_daily_review(payload: dict[str, Any]) -> dict[str, Any]:
    days = min(max(int(payload.get('days') or 1), 1), 30)
    target_date = str(payload.get('date') or core.today_iso())
    end = dt.date.fromisoformat(target_date)
    start = (end - dt.timedelta(days=days - 1)).isoformat()
    entries = core.list_entries({'start': [start], 'end': [target_date], 'limit': ['300'], 'order': ['date']})
    if not entries:
        return {'summary': '这段时间还没有记录。', 'highlights': [], 'blockers': [], 'tomorrow': [], 'risks': []}
    if not os.environ.get('DEEPSEEK_API_KEY', '').strip():
        return core.local_daily_review(entries)
    messages = [{'role': 'system', 'content': '你是一个严谨的科研复盘助手。基于用户本地日程本记录，给出简洁、可执行的中文复盘。只能使用给定记录，不要编造。只输出 JSON，字段为 summary, highlights, blockers, tomorrow, risks。每个数组最多 5 条。'}, {'role': 'user', 'content': json.dumps({'date_range': {'start': start, 'end': target_date}, 'entries': json.loads(core.compact_entry_context(entries, limit=300))}, ensure_ascii=False)}]
    result = core.parse_json_object(core.call_deepseek(messages, temperature=0.2, json_mode=True))
    return {'summary': str(result.get('summary') or ''), 'highlights': [str(item) for item in result.get('highlights', [])][:5], 'blockers': [str(item) for item in result.get('blockers', [])][:5], 'tomorrow': [str(item) for item in result.get('tomorrow', [])][:5], 'risks': [str(item) for item in result.get('risks', [])][:5]}

def ai_ask_records(payload: dict[str, Any]) -> dict[str, Any]:
    question = str(payload.get('question') or '').strip()
    if not question:
        raise ValueError('question is required')
    from daybook.ai.context import search_records
    found = search_records(question,20)
    if not os.environ.get('DEEPSEEK_API_KEY', '').strip():
        return core.local_record_answer(question, found)
    messages = [{'role': 'system', 'content': '你是用户的本地科研日程本问答助手。回答必须基于提供的记录上下文；如果上下文不足，要直接说明不足。输出简洁中文，并列出你引用到的记录 id。'}, {'role': 'user', 'content': json.dumps({'question': question, 'records': json.loads(core.compact_entry_context(found, limit=80))}, ensure_ascii=False)}]
    answer = core.call_deepseek(messages, temperature=0.2)
    return {'answer': answer, 'recordIds': [item['id'] for item in found if item['id'] in answer]}
