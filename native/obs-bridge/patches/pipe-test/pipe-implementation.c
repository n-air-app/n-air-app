/* Compile the unmodified implementation (or its mechanically patched copy).
 * The inspection seam observes ownership only; lifecycle APIs remain upstream. */
#include PIPE_IMPLEMENTATION

size_t mux_pipe_owned_handles(os_process_pipe_t *pipe, HANDLE *handles)
{
	handles[0] = pipe->handle;
	handles[1] = pipe->handle_err;
	handles[2] = pipe->process;
	handles[3] = pipe->shutdown_event;
	handles[4] = pipe->data_event;
	return 5;
}
