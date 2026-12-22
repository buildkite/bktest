"""Buildkite test collector for Pytest."""

import os
import sys
from typing import Tuple

import pytest

from ..collector.payload import Payload
from ..collector.run_env import RunEnvBuilder
from ..collector.api import API
from .span_collector import SpanCollector
from .buildkite_plugin import BuildkitePlugin
from .program_status import FailureMarkers, enabled
from .otel import hookspec as otel_hookspec
from .otel import plugin as otel_plugin

OTEL_PLUGIN_NAME = "buildkite-test-collector-otel"


@pytest.fixture
def spans(request):
    """A pytest fixture which returns an instance of SpanCollector"""
    nodeid = request.node.nodeid
    plugin = getattr(request.config, '_buildkite', None)

    return SpanCollector(plugin=plugin, nodeid=nodeid)


def pytest_addhooks(pluginmanager: pytest.PytestPluginManager) -> None:
    """pytest_addhooks hook callback to declare the OTel span filter hook"""
    pluginmanager.add_hookspecs(otel_hookspec)


@pytest.hookimpl(trylast=True)
def pytest_configure(config):
    """pytest_configure hook callback"""
    env_builder = RunEnvBuilder(os.environ)
    env = env_builder.build()

    config.addinivalue_line("markers",
        "execution_tag(key, value): "
        "add tag to test execution for Buildkite Test Collector. "
        "Both key and value must be a string.")

    tags = env_builder.worker_id_tag()
    payload = Payload.init(env, tags=tags)
    xdist_enabled, is_xdist_worker = _xdist_role(config)
    # The controller replays worker reports. Keep its markers registered until
    # the terminal summary, even when the persistent runner unloads the collector.
    markers = None
    if not is_xdist_worker and enabled(sys.stderr):
        markers = FailureMarkers()
        config.pluginmanager.register(markers)
    plugin = BuildkitePlugin(payload, rootpath=config.rootpath, markers=markers)
    setattr(config, '_buildkite', plugin)
    config.pluginmanager.register(plugin)

    # The xdist controller only replays its workers' reports; the workers
    # upload (JSON or OTel) for themselves.
    if not xdist_enabled or is_xdist_worker:
        otel = otel_plugin.build(os.environ, env, tags, plugin)
        if otel is not None:
            config.pluginmanager.register(otel, name=OTEL_PLUGIN_NAME)


def _xdist_role(config: pytest.Config) -> Tuple[bool, bool]:
    """Return ``(xdist_enabled, is_xdist_worker)`` for this process"""
    xdist_plugin = config.pluginmanager.getplugin("xdist")
    if xdist_plugin is not None:
        numprocesses = config.getoption("numprocesses")
    else:
        numprocesses = None
    xdist_enabled = (
        xdist_plugin is not None
        and numprocesses is not None
        and numprocesses > 0
    )
    return xdist_enabled, hasattr(config, 'workerinput')


@pytest.hookimpl(optionalhook=True)
def pytest_testnodedown(node, error):
    """pytest_testnodedown hook callback (xdist controller) to keep a worker's OTel upload status"""
    otel_plugin.record_worker_status(node, error)


@pytest.hookimpl
def pytest_unconfigure(config):
    """pytest_unconfigure hook callback"""
    plugin = getattr(config, '_buildkite', None)

    if plugin:
        api = API(os.environ)
        xdist_enabled, is_xdist_worker = _xdist_role(config)

        is_controller = not xdist_enabled or (xdist_enabled and not is_xdist_worker)

        # In OTel mode the spans are the upload; the JSON path only writes --json.
        upload_json = plugin.otel is None

        # Without xdist, upload JSON unless OTel mode replaced it
        if not xdist_enabled and upload_json:
            list(api.submit(plugin.payload))

        # When xdist is activated, we want to submit from worker thread only, because they have
        # access to tag data
        if xdist_enabled and is_xdist_worker and upload_json:
            list(api.submit(plugin.payload))

        # We only want a single thread to write to the json file.
        # When xdist is enabled, that will be the controller thread.
        if is_controller:
            # Note that when xdist is used, this JSON output file will NOT contain tags.
            jsonpath = config.option.jsonpath
            if jsonpath:
                plugin.save_payload_as_json(jsonpath, merge=config.option.mergejson)
            otel_plugin.report_worker_losses(config)

        del config._buildkite
        config.pluginmanager.unregister(plugin)
        config.pluginmanager.unregister(name=OTEL_PLUGIN_NAME)

def pytest_addoption(parser):
    """add custom option to pytest"""
    group = parser.getgroup('buildkite', 'Buildkite Test Collector')
    group.addoption(
        '--json',
        default=None,
        action='store',
        dest="jsonpath",
        metavar="path",
        help='save json file at given path'
    )
    group.addoption(
        '--merge-json',
        default=False,
        action='store_true',
        dest="mergejson",
        help='merge json output with existing file, if it exists'
    )
    group.addoption(
        '--tag-filters',
        default=None,
        action='store',
        dest="tag_filters",
        help='filter tests by execution_tag with `key:value`, e.g. `--tag-filters color:red`'
    )
