"""Unit tests for runner/meter.py (no real browser required)."""
import asyncio
import unittest

import meter


class FakeCDP:
    def __init__(self):
        self.handlers = {}
        self.sent = []
        self.detached = False

    def on(self, name, fn):
        self.handlers[name] = fn

    async def send(self, name, params=None):
        self.sent.append((name, params))

    async def detach(self):
        self.detached = True

    def fire(self, name, params):
        self.handlers[name](params)


class FakePage:
    def __init__(self):
        self.listeners = {}

    def is_closed(self):
        return False

    def on(self, ev, fn):
        self.listeners.setdefault(ev, []).append(fn)

    def remove_listener(self, ev, fn):
        if ev in self.listeners and fn in self.listeners[ev]:
            self.listeners[ev].remove(fn)


class FakeContext:
    def __init__(self, pages, cdp=None):
        self.pages = pages
        self.cdp = cdp or FakeCDP()
        self.listeners = {}
        self.routes = []

    def on(self, ev, fn):
        self.listeners.setdefault(ev, []).append(fn)

    def remove_listener(self, ev, fn):
        if ev in self.listeners and fn in self.listeners[ev]:
            self.listeners[ev].remove(fn)

    async def route(self, pattern, fn):
        self.routes.append((pattern, fn))

    async def unroute(self, pattern, fn):
        self.routes = [r for r in self.routes if r != (pattern, fn)]

    async def new_cdp_session(self, page):
        return self.cdp


class FakeRoute:
    def __init__(self, url, resource_type):
        self.request = type("Req", (), {"url": url, "resource_type": resource_type})()
        self.aborted = False
        self.continued = False

    async def abort(self, reason=None):
        self.aborted = True

    async def continue_(self):
        self.continued = True


class MeterTests(unittest.TestCase):
    def test_url_counting_and_media_blocking_rules(self):
        self.assertTrue(meter.should_count_url("https://example.com/a"))
        self.assertTrue(meter.should_count_url("wss://stream.example.com/ws"))
        self.assertFalse(meter.should_count_url("data:image/png;base64,abc"))
        self.assertFalse(meter.should_count_url("blob:https://example.com/123"))
        self.assertFalse(meter.should_count_url("chrome-extension://abc/x.js"))
        self.assertFalse(meter.should_count_url("about:blank"))

        self.assertTrue(meter.should_block_media("https://cdn.example.com/photo.jpg", "image"))
        self.assertTrue(meter.should_block_media("https://cdn.example.com/video.bin", "media"))
        self.assertTrue(meter.should_block_media("https://cdn.example.com/stream/chunk.m4s?token=1", "xhr"))
        self.assertFalse(meter.should_block_media("https://example.com/app.js", "script"))
        self.assertFalse(meter.should_block_media("https://example.com/page", "document"))
        # Captcha assets are never blocked.
        self.assertFalse(meter.should_block_media("https://www.google.com/recaptcha/api2/payload?c=1", "image"))
        self.assertFalse(meter.should_block_media("https://newassets.hcaptcha.com/captcha/v1/abc.jpg", "image"))
        self.assertFalse(meter.should_block_media("https://challenges.cloudflare.com/cdn-cgi/img.png", "image"))

    def test_cdp_metering_and_flow_block_override(self):
        async def run():
            events = []
            page = FakePage()
            cdp = FakeCDP()
            ctx = FakeContext([page], cdp=cdp)
            m = meter.DataMeter("cloak", emit=events.append, block_media=False)
            await m.attach(ctx)
            await asyncio.sleep(0.01)
            self.assertEqual(ctx.routes, [], "blocking is off by default")
            self.assertEqual(cdp.sent[0][0], "Network.enable")
            self.assertEqual(cdp.sent[0][1]["maxTotalBufferSize"], 0)

            cdp.fire("Network.requestWillBeSent", {"requestId": "r1", "request": {"url": "https://example.com/"}})
            cdp.fire("Network.loadingFinished", {"requestId": "r1", "encodedDataLength": 1500})
            cdp.fire("Network.requestWillBeSent", {"requestId": "r2", "request": {"url": "data:text/plain,hi"}})
            cdp.fire("Network.loadingFinished", {"requestId": "r2", "encodedDataLength": 500})
            cdp.fire("Network.webSocketFrameReceived", {"response": {"payloadData": "hello"}})
            self.assertEqual(m.total_bytes, 1505)

            mark = m.mark()
            await m.push_flow_block()
            self.assertEqual(len(ctx.routes), 1)
            img = FakeRoute("https://cdn.example.com/a.webp", "image")
            doc = FakeRoute("https://example.com/index.html", "document")
            await m._route_handler(img)
            await m._route_handler(doc)
            self.assertTrue(img.aborted and not img.continued)
            self.assertTrue(doc.continued and not doc.aborted)
            cdp.fire("Network.requestWillBeSent", {"requestId": "r3", "request": {"url": "https://example.com/api", "postData": "abc"}})
            cdp.fire("Network.loadingFinished", {"requestId": "r3", "encodedDataLength": 200})
            self.assertEqual(m.since(mark), (203, 1))

            await m.pop_flow_block()
            self.assertEqual(ctx.routes, [], "temporary flow override removes route afterwards")

            await m.detach()
            self.assertTrue(cdp.detached)
            self.assertEqual(events, [{"event": "traffic", "bytes": 1708, "blocked": 1}])

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
