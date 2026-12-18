# frozen_string_literal: true

require "webmock/rspec"

RSpec.describe Buildkite::TestCollector::Network do
  let(:registry) { WebMock::StubRegistry.instance }
  let(:tracer) { Buildkite::TestCollector::Tracer.new }
  let(:url) { "https://example.com/" }
  let(:signature) { WebMock::RequestSignature.new(:get, url) }

  before do
    described_class.configure
    allow(Buildkite::TestCollector::Uploader).to receive(:tracer).and_return(tracer)
    stub_request(:get, url).to_return(body: "stubbed response")
  end

  it "annotates a stubbed response when WebMock passes only the request signature" do
    response = registry.response_for_request(signature)

    expect(response.body).to eq("stubbed response")
    expect(tracer.current_span.detail).to include(stubbed: "webmock")
  end

  it "forwards the record keyword so WebMock counts the request" do
    response = registry.response_for_request(signature, record: signature)

    expect(a_request(:get, url)).to have_been_made.once
    expect(response.body).to eq("stubbed response")
    expect(tracer.current_span.detail).to include(stubbed: "webmock")
  end
end
