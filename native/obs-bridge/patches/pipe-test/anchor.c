/* The upstream launcher resolves its working directory via obs.dll.
 * This isolated module supplies that identity only; it exports no OBS API. */
__declspec(dllexport) int mux_pipe_test_anchor(void) { return 1; }
