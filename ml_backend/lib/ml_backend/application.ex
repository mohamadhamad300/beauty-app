defmodule MlBackend.Application do
  use Application

  @impl true
  def start(_type, _args) do
    children = [
      {Phoenix.PubSub, name: MlBackend.PubSub},
      MlBackendWeb.Endpoint,
      MlBackend.ARMakeup,
      {Plug.Cowboy, scheme: :http, plug: MlBackend.Api,
       options: [port: String.to_integer(System.get_env("ML_API_PORT", "4000"))]}
    ]

    opts = [strategy: :one_for_one, name: MlBackend.Supervisor]
    Supervisor.start_link(children, opts)
  end
end
