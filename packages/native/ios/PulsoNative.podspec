Pod::Spec.new do |s|
  s.name = "PulsoNative"
  s.version = "0.11.0"
  s.summary = "Previous native crash diagnostics for Pulso"
  s.author = "Vladimir Castañeda"
  s.license = "MIT"
  s.homepage = "https://github.com/Vdymir/pulso"
  s.source = { :git => s.homepage + ".git", :tag => "v#{s.version}" }
  s.platform = :ios, "15.0"
  s.swift_version = "5.9"
  s.static_framework = true
  s.dependency "ExpoModulesCore"
  s.frameworks = "MetricKit"
  s.source_files = "**/*.swift"
end
