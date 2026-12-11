# yt-dlp inside Pyodide (Android): every HTTP request goes through the app's native HTTP (no CORS) via `leoFetch`,
# a JS async function; run_sync (JSPI) lets yt-dlp's synchronous code wait for it.
import io, json
from pyodide.ffi import run_sync, to_js
from js import leoFetch, leoRunJs
from yt_dlp.networking.common import RequestHandler, Response, register_rh, _REQUEST_HANDLERS
from yt_dlp.networking.exceptions import HTTPError, TransportError
from yt_dlp import YoutubeDL
from yt_dlp.extractor.youtube.jsc._builtin.ejs import EJSBaseJCP
from yt_dlp.extractor.youtube.jsc.provider import register_preference, register_provider
from yt_dlp.extractor.youtube.pot._provider import BuiltinIEContentProvider


@register_rh
class LeoRH(RequestHandler):
    RH_NAME = 'leo'
    _SUPPORTED_URL_SCHEMES = ('http', 'https')
    _SUPPORTED_PROXY_SCHEMES = ()
    _SUPPORTED_FEATURES = ()

    def _validate(self, request):
        pass

    def _send(self, request):
        h = {str(k): str(v) for k, v in dict(self._get_headers(request)).items()}
        data = request.data
        if data is not None and not isinstance(data, bytes):
            data = data.read() if hasattr(data, 'read') else bytes(data)
        try:
            r = run_sync(leoFetch(request.url, request.method, json.dumps(h), to_js(data) if data else None))
        except Exception as e:
            raise TransportError(cause=e) from e
        res = Response(io.BytesIO(bytes(r.body.to_py())), r.url, json.loads(r.headers), r.status)
        if not 200 <= r.status < 300:
            raise HTTPError(res, redirect_loop=False)
        return res


@register_provider
class LeoJCP(EJSBaseJCP, BuiltinIEContentProvider):
    """YouTube's JS challenges (n / sig) solved by the WebView's own JS engine with the yt-dlp-ejs scripts. Without
    them YouTube serves the streams at ~60 KB/s."""
    PROVIDER_NAME = 'leo'
    JS_RUNTIME_NAME = 'leo'

    @property
    def runtime_info(self):
        return True

    def is_available(self, /):
        return True

    def _run_js_runtime(self, stdin, /):
        return run_sync(leoRunJs(stdin))


@register_preference(LeoJCP)
def _leo_preference(provider, requests):
    return 1000


# only our handler (urllib would try sockets, which don't exist here)
for k in list(_REQUEST_HANDLERS):
    if k != 'Leo':
        _REQUEST_HANDLERS.pop(k)


def leo_info(url):
    with YoutubeDL({'quiet': True, 'no_warnings': False, 'noplaylist': True, 'skip_download': True,
                     # only the list is wanted (no ffmpeg here to merge, which the default «best» choice may need)
                     'format': 'all'}) as y:
        j = y.sanitize_info(y.extract_info(url, download=False))
    return json.dumps(j)
