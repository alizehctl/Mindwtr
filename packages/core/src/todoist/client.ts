import type {
    TodoistCreateTaskInput,
    TodoistLabel,
    TodoistProject,
    TodoistSection,
    TodoistTask,
    TodoistUpdateTaskInput,
} from './types';

export const DEFAULT_TODOIST_API_BASE_URL = 'https://api.todoist.com/rest/v2';

export class TodoistApiError extends Error {
    readonly status: number;
    readonly body: string;

    constructor(message: string, status: number, body = '') {
        super(message);
        this.name = 'TodoistApiError';
        this.status = status;
        this.body = body;
    }
}

export class TodoistAuthError extends TodoistApiError {
    constructor(message = 'Todoist authentication failed. Check your API token.', body = '') {
        super(message, 401, body);
        this.name = 'TodoistAuthError';
    }
}

export class TodoistRateLimitError extends TodoistApiError {
    readonly retryAfterMs: number;

    constructor(retryAfterMs: number, body = '') {
        super(`Todoist API rate limit exceeded. Retry after ${retryAfterMs}ms.`, 429, body);
        this.name = 'TodoistRateLimitError';
        this.retryAfterMs = retryAfterMs;
    }
}

export interface TodoistClientOptions {
    apiToken: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
    maxRetries?: number;
    retryBaseDelayMs?: number;
}

const defaultSleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));

export class TodoistApiClient {
    private readonly apiToken: string;
    private readonly baseUrl: string;
    private readonly fetchImpl: typeof fetch;
    private readonly maxRetries: number;
    private readonly retryBaseDelayMs: number;
    private readonly sleep: (ms: number) => Promise<void>;

    constructor(
        options: TodoistClientOptions,
        sleep: (ms: number) => Promise<void> = defaultSleep,
    ) {
        if (!options.apiToken.trim()) {
            throw new TodoistAuthError('Todoist API token is required.');
        }
        this.apiToken = options.apiToken.trim();
        this.baseUrl = (options.baseUrl ?? DEFAULT_TODOIST_API_BASE_URL).replace(/\/+$/, '');
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.maxRetries = options.maxRetries ?? 3;
        this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
        this.sleep = sleep;
    }

    private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
        const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
        const headers: Record<string, string> = {
            Authorization: `Bearer ${this.apiToken}`,
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
            ...((init.headers as Record<string, string>) ?? {}),
        };

        for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
            const response = await this.fetchImpl(url, { ...init, headers });

            if (response.ok) {
                if (response.status === 204) {
                    return undefined as T;
                }
                const text = await response.text();
                return (text ? JSON.parse(text) : undefined) as T;
            }

            const body = await response.text().catch(() => '');

            if (response.status === 401 || response.status === 403) {
                throw new TodoistAuthError(
                    `Todoist authentication failed (${response.status}).`,
                    body,
                );
            }

            if (response.status === 429) {
                const retryAfterHeader = response.headers.get('Retry-After');
                const retryAfterMs = retryAfterHeader
                    ? Math.max(Number(retryAfterHeader) * 1000, this.retryBaseDelayMs)
                    : this.retryBaseDelayMs * 2 ** attempt;
                if (attempt < this.maxRetries) {
                    await this.sleep(retryAfterMs);
                    continue;
                }
                throw new TodoistRateLimitError(retryAfterMs, body);
            }

            if (response.status >= 500 && attempt < this.maxRetries) {
                await this.sleep(this.retryBaseDelayMs * 2 ** attempt);
                continue;
            }

            throw new TodoistApiError(
                `Todoist API request failed (${response.status}) for ${init.method ?? 'GET'} ${path}`,
                response.status,
                body,
            );
        }

        throw new TodoistApiError(`Todoist API request exhausted retries for ${path}`, 500);
    }

    // Projects
    listProjects(): Promise<TodoistProject[]> {
        return this.request<TodoistProject[]>('/projects');
    }

    createProject(input: { name: string; color?: string; is_favorite?: boolean }): Promise<TodoistProject> {
        return this.request<TodoistProject>('/projects', {
            method: 'POST',
            body: JSON.stringify(input),
        });
    }

    updateProject(
        projectId: string,
        input: { name?: string; color?: string; is_favorite?: boolean },
    ): Promise<TodoistProject> {
        return this.request<TodoistProject>(`/projects/${encodeURIComponent(projectId)}`, {
            method: 'POST',
            body: JSON.stringify(input),
        });
    }

    deleteProject(projectId: string): Promise<void> {
        return this.request<void>(`/projects/${encodeURIComponent(projectId)}`, {
            method: 'DELETE',
        });
    }

    // Sections
    listSections(projectId?: string): Promise<TodoistSection[]> {
        const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : '';
        return this.request<TodoistSection[]>(`/sections${query}`);
    }

    createSection(input: { name: string; project_id: string; order?: number }): Promise<TodoistSection> {
        return this.request<TodoistSection>('/sections', {
            method: 'POST',
            body: JSON.stringify(input),
        });
    }

    updateSection(sectionId: string, input: { name: string }): Promise<TodoistSection> {
        return this.request<TodoistSection>(`/sections/${encodeURIComponent(sectionId)}`, {
            method: 'POST',
            body: JSON.stringify(input),
        });
    }

    deleteSection(sectionId: string): Promise<void> {
        return this.request<void>(`/sections/${encodeURIComponent(sectionId)}`, {
            method: 'DELETE',
        });
    }

    // Labels
    listLabels(): Promise<TodoistLabel[]> {
        return this.request<TodoistLabel[]>('/labels');
    }

    createLabel(input: { name: string; color?: string }): Promise<TodoistLabel> {
        return this.request<TodoistLabel>('/labels', {
            method: 'POST',
            body: JSON.stringify(input),
        });
    }

    // Tasks
    listTasks(params?: { projectId?: string; label?: string; filter?: string }): Promise<TodoistTask[]> {
        const search = new URLSearchParams();
        if (params?.projectId) search.set('project_id', params.projectId);
        if (params?.label) search.set('label', params.label);
        if (params?.filter) search.set('filter', params.filter);
        const query = search.toString() ? `?${search.toString()}` : '';
        return this.request<TodoistTask[]>(`/tasks${query}`);
    }

    createTask(input: TodoistCreateTaskInput): Promise<TodoistTask> {
        return this.request<TodoistTask>('/tasks', {
            method: 'POST',
            body: JSON.stringify(input),
        });
    }

    updateTask(taskId: string, input: TodoistUpdateTaskInput): Promise<TodoistTask> {
        return this.request<TodoistTask>(`/tasks/${encodeURIComponent(taskId)}`, {
            method: 'POST',
            body: JSON.stringify(input),
        });
    }

    closeTask(taskId: string): Promise<void> {
        return this.request<void>(`/tasks/${encodeURIComponent(taskId)}/close`, {
            method: 'POST',
        });
    }

    reopenTask(taskId: string): Promise<void> {
        return this.request<void>(`/tasks/${encodeURIComponent(taskId)}/reopen`, {
            method: 'POST',
        });
    }

    deleteTask(taskId: string): Promise<void> {
        return this.request<void>(`/tasks/${encodeURIComponent(taskId)}`, {
            method: 'DELETE',
        });
    }
}
