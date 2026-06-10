/**
 * 智能马桶盖控制器 - 演示模块
 * Git Flow 实战演练示例代码
 */

class SmartToiletController {
  constructor(options = {}) {
    this.seatHeating = options.seatHeating || false;
    this.waterTemp = options.waterTemp || 37;
    this.deodorizer = options.deodorizer || true;
  }

  /**
   * 开启座圈加热
   */
  enableSeatHeating() {
    this.seatHeating = true;
    return '座圈加热已开启';
  }

  /**
   * 关闭座圈加热
   */
  disableSeatHeating() {
    this.seatHeating = false;
    return '座圈加热已关闭';
  }

  /**
   * 设置水温
   * @param {number} temp - 温度 (30-42°C)
   */
  setWaterTemp(temp) {
    if (temp < 30 || temp > 42) {
      throw new Error('水温范围 30-42°C');
    }
    this.waterTemp = temp;
    return `水温设置为 ${temp}°C`;
  }

  /**
   * 获取当前状态
   */
  getStatus() {
    return {
      seatHeating: this.seatHeating,
      waterTemp: this.waterTemp,
      deodorizer: this.deodorizer,
    };
  }
}

module.exports = SmartToiletController;
