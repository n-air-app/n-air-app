#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <util/pipe.h>

__declspec(dllimport) int mux_pipe_test_anchor(void);
size_t mux_pipe_owned_handles(os_process_pipe_t *pipe, HANDLE *handles);

#define PAYLOAD_SIZE 32768

static HANDLE open_event(const char *kind)
{
	char name[96];
	snprintf(name, sizeof(name), "FFmpegMux%s_%lu", kind, GetCurrentProcessId());
	for (int i = 0; i < 500; i++) {
		HANDLE event = OpenEventA(SYNCHRONIZE, FALSE, name);
		if (event) return event;
		Sleep(10);
	}
	return NULL;
}

static int child(const char *mode)
{
	HANDLE shutdown = open_event("Shutdown"), data = open_event("Data");
	if (!shutdown || !data) return 20;
	char name[96];
	snprintf(name, sizeof(name), "\\\\.\\pipe\\FFmpegMuxPipe_%lu", GetCurrentProcessId());
	HANDLE pipe = INVALID_HANDLE_VALUE;
	for (int i = 0; i < 500; i++) {
		pipe = CreateFileA(name, GENERIC_READ, 0, NULL, OPEN_EXISTING, 0, NULL);
		if (pipe != INVALID_HANDLE_VALUE) break;
		Sleep(10);
	}
	if (pipe == INVALID_HANDLE_VALUE) return 21;
	if (!strcmp(mode, "exit")) {
		Sleep(200);
		CloseHandle(pipe);
		CloseHandle(data);
		CloseHandle(shutdown);
		return 17;
	}
	if (!strcmp(mode, "stall")) {
		/* Ignore shutdown: force the timeout/cancel/child-termination path. */
		Sleep(60000);
		return 22;
	}
	/* Give destroy a deterministic chance to signal shutdown first in the
	 * unpatched implementation. The patched producer must wait for drain. */
	Sleep(200);
	HANDLE waits[] = {shutdown, data};
	unsigned char bytes[PAYLOAD_SIZE];
	DWORD received = 0;
	for (;;) {
		DWORD state = WaitForMultipleObjects(2, waits, FALSE, 10000);
		if (state == WAIT_OBJECT_0) break;
		if (state != WAIT_OBJECT_0 + 1) return 23;
		DWORD count = 0;
		if (!ReadFile(pipe, bytes, sizeof(bytes), &count, NULL)) return 24;
		for (DWORD i = 0; i < count; i++)
			if (bytes[i] != (unsigned char)((received + i) % 251)) return 25;
		received += count;
		/* Payload fits one pipe buffer; wait for orderly shutdown only after
		 * every expected byte has been consumed. No helper-reset race. */
		if (received == PAYLOAD_SIZE) {
			if (WaitForSingleObject(shutdown, 10000) != WAIT_OBJECT_0) return 26;
			break;
		}
	}
	CloseHandle(pipe);
	CloseHandle(data);
	CloseHandle(shutdown);
	return received == PAYLOAD_SIZE ? 0 : 27;
}

static int run_case(const char *executable, const char *mode, int baseline)
{
	char command[32768];
	snprintf(command, sizeof(command), "\"%s\" --child %s", executable, mode);
	DWORD handles_before = 0, handles_after = 0;
	GetProcessHandleCount(GetCurrentProcess(), &handles_before);
	os_process_pipe_t *pipe = os_process_pipe_create(command, "m");
	if (!pipe) {
		fprintf(stderr, "%s: create failed\n", mode);
		return 1;
	}
	HANDLE owned[5];
	size_t owned_count = mux_pipe_owned_handles(pipe, owned);
	unsigned char bytes[PAYLOAD_SIZE];
	for (size_t i = 0; i < sizeof(bytes); i++) bytes[i] = (unsigned char)(i % 251);
	size_t written = os_process_pipe_write(pipe, bytes, sizeof(bytes));
	ULONGLONG started = GetTickCount64();
	int result = os_process_pipe_destroy(pipe);
	ULONGLONG elapsed = GetTickCount64() - started;
	GetProcessHandleCount(GetCurrentProcess(), &handles_after);
	int expected = !strcmp(mode, "drain") ? (baseline ? 27 : 0) : -1;
	int closed = 1;
	for (size_t i = 0; i < owned_count; i++) {
		DWORD flags;
		SetLastError(ERROR_SUCCESS);
		if (GetHandleInformation(owned[i], &flags) ||
		    GetLastError() != ERROR_INVALID_HANDLE) closed = 0;
	}
	int ok = written == sizeof(bytes) && result == expected && closed;
	if (!strcmp(mode, "stall")) ok = ok && elapsed >= 29000 && elapsed < 45000;
	else ok = ok && elapsed < 10000;
	printf("%s: %s result=%d elapsed_ms=%llu handles=%lu->%lu owned_closed=%d bytes=%zu\n",
		mode, ok ? "PASS" : "FAIL", result, elapsed,
		handles_before, handles_after, closed, written);
	return ok ? 0 : 1;
}

int main(int argc, char **argv)
{
	if (mux_pipe_test_anchor() != 1) return 5;
	if (argc == 3 && !strcmp(argv[1], "--child")) return child(argv[2]);
	if (argc != 2) return 2;
	char executable[32768];
	if (!GetModuleFileNameA(NULL, executable, sizeof(executable))) return 3;
	int baseline = !strcmp(argv[1], "baseline");
	if (baseline) return run_case(executable, "drain", 1);
	if (strcmp(argv[1], "drain") && strcmp(argv[1], "exit") && strcmp(argv[1], "stall")) return 4;
	return run_case(executable, argv[1], 0);
}
