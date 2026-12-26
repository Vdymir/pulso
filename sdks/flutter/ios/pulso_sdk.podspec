Pod::Spec.new do |s|
  s.name             = 'pulso_sdk'
  s.version          = '0.10.0'
  s.summary          = 'Native crash diagnostics for the Pulso Flutter SDK.'
  s.description      = 'Reads MetricKit crash diagnostics for the Pulso Flutter SDK.'
  s.homepage         = 'https://github.com/Vdymir/pulso'
  s.license          = { :type => 'MIT' }
  s.author           = { 'Pulso' => 'https://github.com/Vdymir/pulso' }
  s.source           = { :path => '.' }
  s.source_files     = 'pulso_sdk/Sources/pulso_sdk/**/*.swift'
  s.dependency 'Flutter'
  s.platform = :ios, '15.0'
  s.frameworks = 'MetricKit'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'i386' }
  s.swift_version = '5.0'
end
