#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdarg.h>
#include <util/bmem.h>
#include <util/dstr.h>
#include <util/pipe.h>

void *bmalloc(size_t size)
{
	void *p = malloc(size);
	if (!p) abort();
	return p;
}

void *brealloc(void *p, size_t size)
{
	void *result = realloc(p, size);
	if (!result) abort();
	return result;
}

void bfree(void *p) { free(p); }

void dstr_ncat(struct dstr *dst, const char *array, const size_t len)
{
	if (!array || !*array || !len) return;
	size_t new_len = dst->len + len;
	dstr_ensure_capacity(dst, new_len + 1);
	memcpy(dst->array + dst->len, array, len);
	dst->len = new_len;
	dst->array[new_len] = 0;
}

void blog(int level, const char *format, ...)
{
	(void)level;
	va_list args;
	va_start(args, format);
	vfprintf(stderr, format, args);
	fputc('\n', stderr);
	va_end(args);
}

size_t os_utf8_to_wcs_ptr(const char *str, size_t len, wchar_t **out)
{
	int count = MultiByteToWideChar(CP_UTF8, 0, str, len ? (int)len : -1, NULL, 0);
	*out = count > 0 ? bmalloc(((size_t)count + 1) * sizeof(wchar_t)) : NULL;
	if (!*out) return 0;
	MultiByteToWideChar(CP_UTF8, 0, str, len ? (int)len : -1, *out, count);
	(*out)[count] = 0;
	return (size_t)count;
}

/* create2 is not exercised: satisfy its argument-helper dependency without
 * linking obs.dll or replacing any pipe lifecycle implementation. */
char **os_process_args_get_argv(const os_process_args_t *args)
{
	(void)args;
	static char *empty[] = {NULL};
	return empty;
}
